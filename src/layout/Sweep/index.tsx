import React, {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {ledgerConnection, ledgerError, ledgerUnavailableReason} from '../../utils/ledger';
import {AccountReport, Asset, ExitAction, Quote, formatUnits, getQuote, inspectAccount, json, minus, prepare,
    prepareTransfer, quoteTemplate, request, refreshExitAction, refreshAmmPosition, refreshTokenBalances, scanRange, units} from '../../sweep/data';
import styles from './styles.less';
import {verifyProtocol} from '../../sweep/protocols';
import {checkAssetQuotes, QuoteCache, QuoteInventory, quoteCacheKey, cachedQuoteChecks, changedQuoteAssets, visibleForQuoteFilter} from '../../sweep/quotes';
import Long from 'long';
import {LedgerAccount} from '../../utils/ledger.transaction';
import {discoveredIndexedPositions} from '../../sweep/reconcile';
import {Pool, ScriptCheck, verifyAmmScripts, ammScanRequest} from '../../sweep/amm';

import {BRIDGE, USDT_ETH_PPT, ETH_RECIPIENT, BridgeQuote, getBridgeQuote, fetchRelayerFee, bridgeTemplate, validateBridge} from '../../sweep/bridge';
import {loadAccounts, storeAccounts} from '../../sweep/accounts';

const explorer = (value: string) => 'https://w8.io/' + value;

function Address({value}: {value: string}) {return <a className={styles.address} href={explorer(value)} target="_blank" rel="noopener noreferrer">{value}</a>;}
function save(value: any, name: string) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], {type: 'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function reserveUnits(text: string): string {
    if (!/^\d+(\.\d{1,8})?$/.test(text)) throw new Error('Enter a WAVES fee reserve with at most 8 decimals.');
    const [whole, fraction = ''] = text.split('.');
    return units((whole + fraction.padEnd(8, '0')).replace(/^0+(?=\d)/, ''));
}
interface Review {report: AccountReport; title: string; tx: any; quote?: Quote; signed?: any; checks?: ScriptCheck[]; pool?: Pool; bridge?: BridgeQuote;}

export default function Sweep() {
    const reviewPanel = useRef<HTMLElement | null>(null);
    const quotePanel = useRef<HTMLDivElement | null>(null);
    const [saved] = useState(loadAccounts);
    const [cacheFailed, setCacheFailed] = useState(false);
    const [reports, setReports] = useState<AccountReport[]>([]);
    const [selected, setSelected] = useState('');
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const [start, setStart] = useState(saved.length ? saved[0].index : 0);
    const [end, setEnd] = useState(saved.length ? saved[saved.length - 1].index : 49);
    const [indexedAccounts, setIndexedAccounts] = useState<LedgerAccount[]>(saved);
    const [scanErrors, setScanErrors] = useState<{address: string; index: number; message: string}[]>([]);
    const [range, setRange] = useState(saved.length ? 'Saved addresses restored. Scan them to fetch current balances.' : 'No Ledger range scanned yet');
    const [watch, setWatch] = useState('');
    const [recipient, setRecipient] = useState('');
    const [reserve, setReserve] = useState('0.05');
    const [output, setOutput] = useState('WAVES');
    const [slippage, setSlippage] = useState('1');
    const [quote, setQuote] = useState<{asset: Asset; value: Quote; address: string; outDecimals: number; outName: string}>();
    const [review, setReview] = useState<Review>();
    const [receipts, setReceipts] = useState<{id: string; title: string; status?: string; address?: string; bridge?: boolean}[]>([]);
    const [showEmpty, setShowEmpty] = useState(false);
    const [historyPages, setHistoryPages] = useState(20);
    const [hideUnquoted, setHideUnquoted] = useState(false);
    const [quoteCache, setQuoteCache] = useState<QuoteCache>({});
    const [quoteOutputs, setQuoteOutputs] = useState<{[asset: string]: {name: string; decimals: number}}>({WAVES: {name: 'WAVES', decimals: 8}});
    const active = reports.find(r => r.account.address === selected);
    const quoteInventory: QuoteInventory | undefined = active && {assets: active.assets,
        context: {address: active.account.address, available: active.available, output: output.trim(), reserve, slippage}};
    const quoteChecks = quoteInventory ? cachedQuoteChecks(quoteInventory, quoteCache) : {};
    const quoteOutput = quoteOutputs[output.trim()] || {name: output.trim(), decimals: 8};
    const priorQuoteInventory = useRef<QuoteInventory>();
    const pendingQuoteIds = useRef<string[]>([]);
    useEffect(() => {if (review) reviewPanel.current?.scrollIntoView({behavior: 'smooth', block: 'start'});}, [review]);
    useEffect(() => {if (quote) quotePanel.current?.scrollIntoView({behavior: 'smooth', block: 'center'});}, [quote]);
    const controller = useRef<AbortController>();
    const mounted = useRef(true);
    const locked = useRef(false);
    const cancelled = () => !mounted.current || !!controller.current && controller.current.signal.aborted;
    useEffect(() => () => {mounted.current = false; controller.current?.abort();}, []);
    const storeReport = (report: AccountReport) => {
        if (!mounted.current) return;
        setReports(old => [...old.filter(r => r.account.address !== report.account.address), report]);
        setSelected(old => old || report.account.address);
    };
    const run = async (work: (signal: AbortSignal) => Promise<void>) => {
        if (locked.current) return;
        locked.current = true; controller.current = new AbortController(); setBusy(true); setError('');
        try {await work(controller.current.signal);} catch (e) {if (mounted.current) setError(ledgerError(e));}
        finally {locked.current = false; if (mounted.current) {setBusy(false); setStatus(''); setReports(old => old.map(r => r.scanStatus && r.scanStatus.startsWith('Scanning ') ? {...r, scanStatus: 'Protocol scan incomplete. Use Full rescan to retry; fetched balances are retained.'} : r));}}
    };
    const scanAccounts = async (signal: AbortSignal, derive: (index: number) => Promise<LedgerAccount[]>) => {
        let count = 0, failures = 0; setScanErrors([]);
        setRange(`Scanning indices ${start}–${end}`);
        const derived: LedgerAccount[] = [];
        let scanRequest = request(signal);
        await scanRange(start, end, async index => {
            const page = await derive(index); derived.push(...page.filter(a => a.index <= end));
            scanRequest = ammScanRequest(derived.map(a => a.address), request(signal));
            return page;
        }, async account => {
            setStatus(`Inspecting Ledger index ${account.index} · ${account.address}. Ledger can be disconnected.`);
            return inspectAccount(account, signal, scanRequest, historyPages, storeReport);
        }, report => {storeReport(report); count++; setRange(`Indices ${start}–${end}: ${count} accounts checked`);}, cancelled,
        (account, error) => {failures++; setScanErrors(old => [...old, {address: account.address, index: account.index, message: error.message}]);});
        setRange(`Indices ${start}–${end}: ${count} accounts checked, ${failures} failed. Other indices and Ledger passphrases are not covered.`);
    };
    const connectAndScan = () => run(async signal => {
        setStatus('Unlock Ledger, open Waves, then choose the device.');
        if (!ledgerConnection.getAccounts(87).length) await ledgerConnection.connect(87, cancelled);
        let firstPage = true;
        await scanAccounts(signal, async index => {
            setStatus(`Indexing Ledger addresses ${index}–${Math.min(index + 9, end)} before network scanning…`);
            const page = await ledgerConnection.discoverAccounts(index, 87, cancelled);
            const replace = firstPage; firstPage = false;
            setIndexedAccounts(old => [...(replace ? [] : old), ...page.filter(a => a.index <= end)]); return page;
        });
    });
    useEffect(() => {setCacheFailed(!storeAccounts(indexedAccounts));}, [indexedAccounts]);
    const scanIndexed = () => run(async signal => {
        const accounts = indexedAccounts.filter(a => a.index >= start && a.index <= end);
        const req = ammScanRequest(accounts.map(a => a.address), request(signal));
        setScanErrors([]);
        for (const account of accounts) {
            if (signal.aborted) break;
            setStatus(`Inspecting saved Ledger index ${account.index}. Ledger is not needed.`);
            try {storeReport(await inspectAccount(account, signal, req, historyPages, storeReport));}
            catch (e) {if (signal.aborted) throw e; setScanErrors(old => [...old, {address: account.address, index: account.index, message: e.message}]);}
        }
        setRange(`Scanned ${accounts.length} saved addresses in indices ${start}–${end}. Unindexed addresses are not covered.`);
    });
    const retryFailed = () => run(async signal => {
        const failed = scanErrors.slice();
        const req = ammScanRequest(failed.map(a => a.address), request(signal));
        for (const failure of failed) {
            if (signal.aborted) break;
            const account = indexedAccounts.find(a => a.index === failure.index && a.address === failure.address);
            if (!account) continue;
            setStatus(`Retrying Ledger index ${account.index}. Ledger can be disconnected.`);
            try {
                storeReport(await inspectAccount(account, signal, req, historyPages, storeReport));
                setScanErrors(old => old.filter(e => e.address !== account.address));
            } catch (e) {
                if (signal.aborted) throw e;
                setScanErrors(old => old.map(f => f.address === account.address ? {...f, message: e.message} : f));
            }
        }
        setRange('Retry finished. Any remaining failed accounts are listed below.');
    });
    const indexedRangeReady = indexedAccounts.some(a => a.index >= start && a.index <= end);
    const reconnectLedger = () => run(async () => {
        setStatus('Reconnect Ledger, unlock it and open Waves, then choose the device.');
        await ledgerConnection.connect(87, cancelled);
    });
    const refresh = (report: AccountReport) => run(async signal => {
        setStatus('Refreshing balances, protocol positions and history…'); setQuote(undefined); setReview(undefined);
        storeReport(await inspectAccount(report.account, signal, request(signal), historyPages, storeReport));
    });
    const refreshBalances = (report: AccountReport) => run(async signal => {
        setStatus('Refreshing token balances directly from the node…'); setQuote(undefined); setReview(undefined);
        storeReport(await refreshTokenBalances(report, request(signal)));
    });
    const refreshPool = (report: AccountReport, pool: Pool) => run(async signal => {
        setStatus('Refreshing balances and this pool only…'); setQuote(undefined); setReview(undefined);
        storeReport(await refreshAmmPosition(report, pool, signal));
    });
    const exit = (report: AccountReport, action: ExitAction) => run(async signal => {
        setStatus('Rechecking the position before preparing…'); setReview(undefined);
        const req = request(signal);
        const {report: fresh, action: current} = await refreshExitAction(report, action, signal, req);
        storeReport(fresh);
        const tx = await prepare(fresh.account, current.tx, request(signal), current.checks);
        const pool = fresh.ammPositions.find(p => current.id.startsWith('amm:' + p.address + ':'));
        setReview({report: fresh, title: current.title + ' · ' + current.detail, tx, checks: current.checks, pool});
    });
    const transfer = (report: AccountReport, asset: Asset) => run(async signal => {
        setStatus('Checking current balance and transfer fee…'); setReview(undefined);
        const tx = await prepareTransfer(report, asset, recipient.trim(), reserveUnits(reserve), request(signal));
        setReview({report, title: `Transfer ${formatUnits(tx.amount, asset.decimals)} ${asset.name}`, tx});
    });
    const bridgeUsdt = (report: AccountReport) => run(async signal => {
        setStatus('Checking USDT balance, bridge availability and current Ethereum delivery fees…'); setReview(undefined); setQuote(undefined);
        const req = request(signal), fee = () => fetchRelayerFee(signal);
        const bridge = await getBridgeQuote(report.account, req, fee);
        const checks = [BRIDGE];
        const tx = await prepare(report.account, bridgeTemplate(bridge), req, checks);
        await validateBridge(bridge, {...tx, sender: report.account.address}, req, fee);
        setReview({report, title: `Bridge ${formatUnits(bridge.amount, 6)} USDT to Ethereum`, tx, checks, bridge});
    });
    const quoteAsset = (report: AccountReport, asset: Asset) => run(async signal => {
        setQuote(undefined); setReview(undefined); setStatus('Getting an executable Puzzle Swap quote…');
        const req = request(signal); let amount = asset.id === 'WAVES' ? units((await req('/addresses/balance/details/' + report.account.address)).available)
            : units((await req(`/assets/balance/${report.account.address}/${asset.id}`)).balance);
        if (asset.id === 'WAVES') amount = minus(amount, reserveUnits(reserve));
        const outId = output.trim();
        const outAsset = outId === 'WAVES' ? {decimals: 8, name: 'WAVES'} : await req('/assets/details/' + encodeURIComponent(outId));
        const value = await getQuote(asset.id, outId, amount, Math.round(Number(slippage) * 100), signal);
        setQuote({asset, value, address: report.account.address, outDecimals: outAsset.decimals, outName: outAsset.name});
    });
    const prepareSwap = () => run(async signal => {
        if (!quote || !active || quote.address !== active.account.address) throw new Error('Get a quote for the selected account.');
        const q = quote.value; const template = quoteTemplate(q);
        const req = request(signal);
        const tx = await prepare(active.account, template, req);
        const available = units((await req('/addresses/balance/details/' + active.account.address)).available);
        if (q.assetIn === 'WAVES') minus(minus(available, q.amountIn), String(tx.fee));
        else minus(units((await req(`/assets/balance/${active.account.address}/${q.assetIn}`)).balance), q.amountIn);
        setReview({report: active, title: `Swap ${formatUnits(q.amountIn, quote.asset.decimals)} ${quote.asset.name} → ${quote.outName}`, tx, quote: q});
    });
    const checkQuotes = (force = true, assetIds?: string[]) => run(async signal => {
        if (!active || !quoteInventory) return;
        const outId = output.trim(); const req = request(signal);
        const details = outId === 'WAVES' ? {name: 'WAVES', decimals: 8} : await req('/assets/details/' + encodeURIComponent(outId));
        setQuoteOutputs(old => ({...old, [outId]: details}));
        const ranked = active.assets.filter(a => (!assetIds || assetIds.includes(a.id)) && (force || !quoteChecks[a.id])).sort((a, b) => {
            const value = (id: string) => {const item = active.indexedBalances.find(p => p.assetId === id); const usd = Number(item && item.amounts && item.amounts.usd); return Number.isFinite(usd) ? usd : 0;};
            return value(b.id) - value(a.id);
        });
        await checkAssetQuotes(ranked, outId, async asset => {
            setStatus('Checking Puzzle quote for ' + asset.name + '…');
            const amount = asset.id === 'WAVES' ? minus(active.available, reserveUnits(reserve)) : asset.balance;
            return getQuote(asset.id, outId, amount, Math.round(Number(slippage) * 100), signal);
        }, (asset, result) => setQuoteCache(old => ({...old, [quoteCacheKey(asset, quoteInventory.context)]: result})), cancelled);
    });
    const sign = () => run(async signal => {
        if (!review || review.signed) return;
        if (review.quote) quoteTemplate(review.quote);
        if (review.bridge) await validateBridge(review.bridge, {...review.tx, sender: review.report.account.address}, request(signal), () => fetchRelayerFee(signal));
        if (review.tx.dApp) await verifyProtocol(review.tx.dApp, request(signal));
        await verifyAmmScripts(review.checks || [], request(signal));
        const a = review.report.account;
        if (a.index === undefined) throw new Error('Connect and scan the Ledger that holds this address, or export the draft to the IDE signer.');
        const currentScript = await request(signal)('/addresses/scriptInfo/' + a.address);
        if (currentScript.script && currentScript.script !== 'base64:BgICCAIAAACM2Hc5') throw new Error('Custom account script: use the IDE signer with its required proofs.');
        setStatus(`Confirm Ledger account ${a.index}, then review the transaction on the device.`);
        const signer = await ledgerConnection.selectAccount(a.index, 87);
        if (signer.publicKey !== review.tx.senderPublicKey) throw new Error('This Ledger does not control the required sender.');
        const signed = await ledgerConnection.sign(review.tx, 'https://nodes.wx.network', 87, 0, cancelled);
        if (!cancelled()) setReview({...review, signed});
    });
    const publish = () => run(async signal => {
        if (!review || !review.signed) return;
        if (Date.now() - review.tx.timestamp > 90 * 60000) throw new Error('Transaction is too old. Prepare and sign again.');
        if (review.quote) quoteTemplate(review.quote);
        if (review.bridge) await validateBridge(review.bridge, {...review.tx, sender: review.report.account.address}, request(signal), () => fetchRelayerFee(signal));
        setStatus('Validating the signed transaction against current chain state…');
        const req = request(signal); const validation = await req('/debug/validate', review.signed);
        if (validation.valid !== true) throw new Error(validation.error || 'Node validation failed.');
        setStatus('Publishing the transaction you reviewed…');
        await verifyAmmScripts(review.checks || [], req);
        const result = await req('/transactions/broadcast', review.signed);
        if (!result.id) throw new Error('Node did not return a transaction ID. Check the explorer before retrying.');
        setReceipts(old => [{id: result.id, title: review.title, address: review.report.account.address, bridge: !!review.bridge}, ...old]); setReview(undefined); setQuote(undefined);
        setStatus('Submitted. Waiting for confirmation…');
        // UTX acceptance is not confirmation. Poll briefly, never resubmit, and
        // retain the receipt even when the user stops or the node is unavailable.
        const confirmationDeadline = Date.now() + 45000;
        for (let attempt = 0; attempt < 15 && Date.now() < confirmationDeadline; attempt++) {
            await new Promise<void>(resolve => {const done = () => {clearTimeout(timer); signal.removeEventListener('abort', done); resolve();}; const timer = setTimeout(done, 3000); signal.addEventListener('abort', done); if (signal.aborted) done();});
            if (signal.aborted) return;
            let confirmed: any;
            try {confirmed = await req('/transactions/info/' + result.id);} catch (e) {if (signal.aborted) return; continue;}
            if (!confirmed.height) continue;
            const failed = confirmed.applicationStatus === 'script_execution_failed';
            setReceipts(old => old.map(r => r.id === result.id ? {...r, status: failed ? 'Failed on chain — inspect before retrying' : 'Confirmed at block ' + confirmed.height} : r));
            setStatus('Refreshing balances after confirmation…');
            storeReport(review.pool ? await refreshAmmPosition(review.report, review.pool, signal, req) : await refreshTokenBalances(review.report, req));
            return;
        }
    });
    const exportExits = () => run(async signal => {
        const drafts: any[] = [], notices: any[] = [];
        for (const report of reports.filter(r => r.used)) {
            setStatus('Preparing unsigned exits for ' + report.account.address);
            let fresh = report;
            for (const prior of report.actions) {
                try {
                    setStatus('Rechecking ' + prior.title + ' for ' + report.account.address);
                    const checked = await refreshExitAction(fresh, prior, signal, request(signal));
                    fresh = checked.report; storeReport(fresh);
                    const action = checked.action;
                    drafts.push({sender: fresh.account.address, ledgerIndex: fresh.account.index, title: action.title,
                        detail: action.detail, scriptChecks: action.checks, transaction: await prepare(fresh.account, action.tx, request(signal), action.checks)});
                } catch (e) {
                    if (signal.aborted) throw e;
                    notices.push({address: fresh.account.address, action: prior.title, error: e.message});
                }
            }
            notices.push({address: fresh.account.address, issues: fresh.issues, positions: fresh.positions, ammPositions: fresh.ammPositions});
        }
        save({network: 'mainnet', createdAt: new Date().toISOString(),
            instructions: 'Unsigned snapshots only. Recheck each action before signing. Confirm each transaction, then refresh to discover dependent claims and updated amounts. Keep WAVES for all remaining fees. Never replay a submitted transaction.',
            drafts, notices}, 'waves-sweep-withdrawal-drafts.json');
    });
    const checkReceipts = () => run(async signal => {
        const checked = [];
        for (const receipt of receipts) {
            try {
                const tx = await request(signal)('/transactions/info/' + receipt.id);
                checked.push({...receipt, status: tx.height ? (tx.applicationStatus === 'script_execution_failed' ? 'Failed on chain — inspect before retrying' : 'Confirmed at block ' + tx.height) : 'Not confirmed'});
            } catch (e) {if (signal.aborted) throw e; checked.push({...receipt, status: 'Confirmation unavailable; inspect the explorer before retrying'});}
        }
        setReceipts(checked);
        const addresses = new Set(checked.filter(r => r.status.startsWith('Confirmed') && r.address).map(r => r.address));
        for (const report of reports.filter(r => addresses.has(r.account.address))) {
            setStatus('Refreshing confirmed account balances…');
            storeReport(await refreshTokenBalances(report, request(signal)));
        }
    });
    useEffect(() => {
        const previous = priorQuoteInventory.current;
        if (!hideUnquoted || !quoteInventory || !previous || previous.context.address !== quoteInventory.context.address ||
            previous.context.output !== quoteInventory.context.output || previous.context.slippage !== quoteInventory.context.slippage) pendingQuoteIds.current = [];
        else pendingQuoteIds.current = Array.from(new Set([...pendingQuoteIds.current,
            ...changedQuoteAssets(previous, quoteInventory, quoteCache).map(a => a.id)]));
        priorQuoteInventory.current = quoteInventory;
    }, [active, output, reserve, slippage, hideUnquoted]);
    useEffect(() => {
        if (busy || !hideUnquoted || !active || !pendingQuoteIds.current.length) return;
        const ids = pendingQuoteIds.current; pendingQuoteIds.current = [];
        checkQuotes(false, ids);
    }, [busy, active, output, reserve, slippage, hideUnquoted]);
    const display = reports.filter(r => showEmpty || r.used || r.issues.length > 0);
    return <main className={styles.page}><div className={styles.shell}>
        <nav><Link to="/">← Waves IDE</Link><Link to="/dao">PWR DAO</Link><Link to="/evm-sweep">EVM fund finder</Link><span>Mainnet · Ledger</span></nav>
        <header><span className={styles.eyebrow}>WALLET CLEANUP</span><h1>Find it. Unlock it.<br/><em>Bring it home.</em></h1>
            <p>Discover Ledger accounts, withdraw protocol positions, then sell through Puzzle Swap or transfer your assets.</p></header>
        <section className={styles.panel}>
            <h2>1 · Discover accounts</h2><p>Scan an explicit range, including empty gaps. No seed or private key is requested.</p>
            <div className={styles.row}>
                <label>First index<input type="number" min="0" value={start} disabled={busy} onChange={e => setStart(Number(e.target.value))}/></label>
                <label>Last index<input type="number" min="0" value={end} disabled={busy} onChange={e => setEnd(Number(e.target.value))}/></label>
                <label>History per account<select value={historyPages} disabled={busy} onChange={e => setHistoryPages(Number(e.target.value))}>
                    <option value={20}>Up to 2,000 transactions</option><option value={100}>Up to 10,000 transactions</option><option value={1000}>Up to 100,000 transactions</option>
                </select></label>
                <button className={styles.primary} disabled={busy || !!ledgerUnavailableReason()} onClick={connectAndScan}>Index Ledger addresses & scan</button>
                <button disabled={busy || !indexedRangeReady} onClick={scanIndexed}>Scan saved addresses</button>
                {scanErrors.length > 0 && <button disabled={busy} onClick={retryFailed}>Retry failed accounts ({scanErrors.length})</button>}
                <button disabled={busy || !!ledgerUnavailableReason()} onClick={reconnectLedger}>Reconnect Ledger</button>
                {busy && <button onClick={() => controller.current?.abort()}>Stop</button>}
            </div>
            {ledgerUnavailableReason() && <p>{ledgerUnavailableReason()}</p>}
            <small>{range}</small>{indexedAccounts.length > 0 && <small>{indexedAccounts.length} public Ledger addresses saved in this browser. Rescanning does not require Ledger; signing still does.</small>}
            {cacheFailed && <p className={styles.warning}>Browser storage is unavailable. Addresses remain available until this page is closed.</p>}
            {scanErrors.map(e => <p key={e.address} className={styles.error}>Ledger index {e.index}: {e.message} <Address value={e.address}/> — retry this index or inspect the address.</p>)}
            <div className={styles.row}><input className={styles.wide} value={watch} disabled={busy} onChange={e => setWatch(e.target.value)} placeholder="Or inspect a mainnet address without connecting" aria-label="Watch address"/>
                <button disabled={busy || !watch.trim()} onClick={() => run(async signal => {setStatus('Inspecting address…'); const r = await inspectAccount({address: watch.trim(), publicKey: ''}, signal, request(signal), historyPages, storeReport);storeReport(r);setSelected(r.account.address);})}>Inspect address</button>
                <button disabled={busy || !reports.length} onClick={() => save({range, indexedAccounts, reports, receipts}, 'waves-sweep-inventory.json')}>Export inventory</button>
                <button disabled={busy || !reports.some(r => r.actions.length > 0)} onClick={exportExits}>Export all withdrawal drafts</button></div>
        </section>
        {status && <p className={styles.status} role="status">{status}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.workspace}><aside className={styles.panel}>
            <h2>{reports.filter(r => r.used).length} used accounts</h2>
            <label><input type="checkbox" checked={showEmpty} onChange={e => setShowEmpty(e.target.checked)}/> Show empty accounts</label>
            {!display.length && <p>Your scanned accounts will appear here.</p>}
            {display.map(r => <button key={r.account.address} className={selected === r.account.address ? styles.chosen : styles.account}
                disabled={busy} onClick={() => {setSelected(r.account.address);setQuote(undefined);setReview(undefined);}}>
                <strong>{r.account.index === undefined ? 'Watch address' : `Ledger index ${r.account.index}`}</strong>
                <small>{r.account.address.slice(0, 9)}…{r.account.address.slice(-7)}</small>
                <span>{formatUnits(r.available)} WAVES available</span><small>{r.assets.filter(a => a.balance !== '0').length} assets · {r.actions.length} available exit actions</small>
            </button>)}
        </aside><div>
            {active ? <>
                <section className={styles.panel}><div className={styles.heading}><h2>2 · Unlock funds</h2><button disabled={busy} onClick={() => refresh(active)}>Full rescan (includes history)</button></div>
                    <p>Prepare checks current balances and the selected protocol only. It does not scan transaction history.</p>
                    <Address value={active.account.address}/>{active.scanStatus && <p className={styles.warning}>{active.scanStatus}</p>}<small>Checked at block {active.height.toLocaleString()} · {new Date(active.scannedAt).toLocaleTimeString()}</small>
                    {active.actions.filter(a => !a.id.startsWith('amm:')).map(a => <div className={styles.item} key={a.id}><div><strong>{a.title}</strong><small>{a.detail}</small></div><button disabled={busy} onClick={() => exit(active, a)}>Prepare</button></div>)}
                    {!active.actions.length && <p>No supported exit is currently available. Check locked positions and protocol coverage below.</p>}
                    {active.positions.map(p => <div key={p.dao} className={styles.item}><div><strong>{p.name}</strong><small>{p.status}</small>
                        <span>{formatUnits(p.committed)} committed · {formatUnits(p.withdrawing)} withdrawing</span>
                        {p.withdrawHeight !== undefined && <small>Claim at block {p.withdrawHeight.toLocaleString()}</small>}</div></div>)}
                    {active.ammPositions.map(p => <div key={p.address} className={styles.item}><div><strong>{p.name}</strong>
                        <small>{formatUnits(p.staked, p.decimals)} LP staked · {formatUnits(p.wallet, p.decimals)} LP in wallet</small>
                        <small>{p.status}</small><Address value={p.address}/>
                        {p.pauseController && <small>Pause controller: <Address value={p.pauseController}/></small>}</div>
                        <div className={styles.row}>{active.actions.filter(a => a.id.startsWith('amm:' + p.address + ':')).map(a =>
                            <button disabled={busy} key={a.id} onClick={() => exit(active, a)}>{a.id.endsWith(':exit') ? 'Unstake & redeem' : a.id.endsWith(':redeem') ? 'Redeem LP' : a.id.endsWith(':claim') ? 'Claim rewards' : 'Unstake LP only'}</button>)}
                            <button disabled={busy} onClick={() => refreshPool(active, p)}>Refresh pool</button></div></div>)}
                    {active.locked.filter(p => !active.ammPositions.some(a => a.lp === p.assetId) && !p.name.startsWith('PWR')).map((p, i) => <div className={styles.item} key={'locked:' + i}><div><strong>{p.name}</strong><small>{formatUnits(p.amount, p.decimals)} held in protocol</small></div></div>)}
                    {discoveredIndexedPositions(active).map((p, i) => <div className={styles.item} key={'indexed:' + i}><div><strong>{p.name}</strong><small>{p.amount} · {p.kind} · reported by Wscan</small><small>Discovery reference; may include positions listed above. Available withdrawal actions use current on-chain amounts.</small></div></div>)}
                    <details open><summary>Protocol coverage · {active.issues.length} coverage notices</summary>
                        <p>Direct actions cover native WAVES leases, PWR DAO exits/rewards, classic PUZZLE staking, AXLY, PETE/NFT staking, UNIT0, SWOP, WX locks, NSBT/SURF, L2MP, PLUTO and VIRES locks/dividends. Puzzle and Arkimals AMM positions are discovered from the pool catalog and chain state, including staked LP. Lending markets, other AMMs and unreviewed pool contracts still require separate withdrawal adapters.</p>
                        {active.indexed.map((p, i) => <div className={styles.item} key={i}><div><strong>{p.dapp_name || p.dapp}</strong><small>Wscan reports claimable rewards. Match this entry to the available actions; otherwise it needs a separate adapter.</small><Address value={p.dapp}/></div></div>)}
                        {active.issues.map((issue, i) => <p className={styles.warning} key={i}>{issue}</p>)}
                        <h3>Contracts found in transaction history</h3><p>Past interaction does not prove a remaining balance. This list also does not cover positions deposited by other accounts.</p>
                        {active.protocols.map(p => <div key={p}><Address value={p}/></div>)}
                        <a href={`https://wscan.io/${active.account.address}/portfolio`} target="_blank" rel="noopener noreferrer">Cross-check the Wscan portfolio ↗</a>
                    </details>
                </section>
                <section className={styles.panel}><div className={styles.heading}><h2>3 · Sell or transfer</h2><button disabled={busy} onClick={() => refreshBalances(active)}>Refresh token balances</button></div>
                    <small>Token balances checked {active.balancesAt ? new Date(active.balancesAt).toLocaleTimeString() : 'during the account scan'}. This refresh skips protocol scans; use Full rescan for NFTs and all withdrawal positions.</small><p>Refresh after every confirmed withdrawal. Keep WAVES for remaining claims and swaps; transfer the last WAVES only when finished.</p>
                    <div className={styles.row}><label className={styles.wide}>Transfer destination<input value={recipient} disabled={busy} onChange={e => {setRecipient(e.target.value);setReview(undefined);}} placeholder="3P…"/></label>
                        <label>Keep WAVES for fees<input value={reserve} disabled={busy} onChange={e => {setReserve(e.target.value);setQuote(undefined);setReview(undefined);}}/></label></div>
                    <div className={styles.row}><label className={styles.wide}>Puzzle output asset<select value={output === 'WAVES' || output === USDT_ETH_PPT ? output : 'custom'} disabled={busy}
                        onChange={e => {setOutput(e.target.value === 'custom' ? '' : e.target.value);setQuote(undefined);setReview(undefined);}}>
                        <option value="WAVES">WAVES</option><option value={USDT_ETH_PPT}>USDT-ETH-PPT (USDT-ERC20-PPT)</option><option value="custom">Custom asset ID</option>
                    </select></label>
                        {output !== 'WAVES' && output !== USDT_ETH_PPT && <label className={styles.wide}>Custom output asset ID<input value={output} disabled={busy}
                            onChange={e => {setOutput(e.target.value);setQuote(undefined);setReview(undefined);}} placeholder="Waves asset ID"/></label>}
                        <label>Slippage %<input type="number" min="0" max="5" step="0.1" value={slippage} disabled={busy} onChange={e => {setSlippage(e.target.value);setQuote(undefined);setReview(undefined);}}/></label></div>
                    {active.assets.some(a => a.id === USDT_ETH_PPT && a.balance !== '0') && <div className={styles.item}><div><strong>Bridge USDT to Ethereum</strong>
                        <small>Send the full USDT-ETH-PPT balance to your saved Ethereum address. Current fees and net received are shown before signing.</small>
                        <a href={'https://etherscan.io/address/' + ETH_RECIPIENT} target="_blank" rel="noopener noreferrer">{ETH_RECIPIENT}</a></div>
                        <button disabled={busy} onClick={() => bridgeUsdt(active)}>Bridge USDT to Ethereum</button></div>}
                    <div className={styles.row}><label><input type="checkbox" checked={hideUnquoted} disabled={busy} onChange={e => {setHideUnquoted(e.target.checked); if (e.target.checked) checkQuotes(false);}}/> Hide assets without a swap quote</label>
                        <button disabled={busy} onClick={() => checkQuotes()}>Recheck quotes</button></div>
                    {hideUnquoted && <small>Ordered by cached quoted proceeds. {active.assets.filter(a => a.balance !== '0' && !visibleForQuoteFilter(a, quoteChecks[a.id], output.trim())).length} assets hidden (no route or NFT). The filter stays on after trades; only changed balances are rechecked. Output-token holdings, unchecked assets and request errors stay visible. Recheck quotes updates all estimates, including after changing output or slippage. Stop keeps completed results. Fetch a fresh Puzzle quote before a swap. Uncheck to transfer hidden assets.</small>}
                    {active.assets.filter(a => a.balance !== '0' && (!hideUnquoted || visibleForQuoteFilter(a, quoteChecks[a.id], output.trim()))).sort((a, b) => {
                        if (hideUnquoted) {
                            const qa = quoteChecks[a.id], qb = quoteChecks[b.id];
                            if (qa && qa.status === 'quoted' && qb && qb.status === 'quoted') return Long.fromString(qb.quote.expectedOut).compare(Long.fromString(qa.quote.expectedOut));
                            if (qa && qa.status === 'quoted') return -1;
                            if (qb && qb.status === 'quoted') return 1;
                        }
                        return a.id === 'WAVES' ? 1 : b.id === 'WAVES' ? -1 : 0;
                    }).map(a => <div className={styles.item} key={a.id}>
                        <div><strong>{a.name}{a.nft ? ' · NFT' : ''}</strong><small>{a.id}</small><span>{formatUnits(a.balance, a.decimals)}</span>
                            {quoteChecks[a.id] && <small>{quoteChecks[a.id].status === 'quoted' ? `Quote: ${formatUnits((quoteChecks[a.id] as {status: 'quoted'; quote: Quote}).quote.expectedOut, quoteOutput.decimals)} ${quoteOutput.name}` : (quoteChecks[a.id] as {message: string}).message}</small>}</div>
                        <div className={styles.row}><button disabled={busy || a.nft || a.id === output.trim()} onClick={() => quoteAsset(active, a)}>Puzzle quote</button>
                            {active.actions.filter(action => action.id.endsWith(':redeem') && active.ammPositions.some(p => p.lp === a.id && action.id === 'amm:' + p.address + ':redeem')).map(action =>
                                <button disabled={busy} key={action.id} onClick={() => exit(active, action)}>Redeem LP</button>)}
                            <button disabled={busy || !recipient.trim()} onClick={() => transfer(active, a)}>Transfer</button></div></div>)}
                    {quote && quote.address === active.account.address && <div className={styles.quote} ref={quotePanel}>
                        <h3>Puzzle Swap quote</h3><p>{formatUnits(quote.value.amountIn, quote.asset.decimals)} {quote.asset.name} → <strong>{formatUnits(quote.value.expectedOut, quote.outDecimals)} {quote.outName}</strong></p>
                        {quote.value.roundingDust && quote.value.roundingDust !== '0' && <small>Puzzle split rounding leaves {formatUnits(quote.value.roundingDust, quote.asset.decimals)} {quote.asset.name} in this wallet. Refresh after the swap to transfer remaining dust.</small>}
                        <p>Estimated rate: 1 {quote.asset.name} ≈ {(Number(formatUnits(quote.value.expectedOut, quote.outDecimals)) / Number(formatUnits(quote.value.amountIn, quote.asset.decimals))).toPrecision(8)} {quote.outName}</p>
                        <p>Minimum received: {formatUnits(quote.value.minOut, quote.outDecimals)} {quote.outName} · Price impact: {(quote.value.priceImpact * 100).toFixed(2)}%</p>
                        <small>Includes Puzzle's quoted aggregator fee; network fee is shown in the transaction review. Quoted {new Date(quote.value.fetchedAt).toLocaleTimeString()}, valid here for 60 seconds.</small>
                        <button disabled={busy} onClick={prepareSwap}>Prepare this swap</button><details><summary>Route</summary><pre>{JSON.stringify(quote.value.routes, null, 2)}</pre></details>
                    </div>}
                </section>
            </> : <section className={styles.panel}><h2>Your exit plan starts here</h2><p>Connect Ledger or inspect an address. The tool prepares transactions; nothing moves during discovery.</p></section>}
        </div></div>
        {review && <section className={styles.review} ref={reviewPanel}><div className={styles.heading}><h2>Review · {review.title}</h2><button disabled={busy} onClick={() => setReview(undefined)}>Close</button></div>
            <p>Sender / signer: <Address value={review.report.account.address}/></p>
            {review.tx.recipient && <p>Destination: <Address value={review.tx.recipient}/></p>}
            {review.bridge && <div><p>Ethereum mainnet destination: <a href={'https://etherscan.io/address/' + ETH_RECIPIENT} target="_blank" rel="noopener noreferrer">{ETH_RECIPIENT}</a></p>
                <p>Protocol fee: {formatUnits(review.bridge.protocolFee, 6)} USDT · Ethereum delivery fee: {formatUnits(review.bridge.relayerFee, 6)} USDT</p>
                <p>Receive: <strong>{formatUnits(review.bridge.received, 6)} USDT on Ethereum</strong></p>
                <small>Waves confirmation starts the bridge transfer. Ethereum delivery is separate; track completion in the <a href="https://bridge.pepe.team/explorer" target="_blank" rel="noopener noreferrer">PepeBridge explorer</a>. Quote expires after 5 minutes.</small></div>}
            <p>Fee: {formatUnits(review.tx.fee)} WAVES · Mainnet · Proof slot 1</p>
            <pre>{JSON.stringify(review.signed || review.tx, null, 2)}</pre>
            <div className={styles.row}><button disabled={busy} onClick={() => save(review.signed || review.tx, 'waves-sweep-transaction.json')}>Export JSON</button>
                {!review.signed && <button disabled={busy || !!ledgerUnavailableReason()} onClick={reconnectLedger}>Reconnect Ledger</button>}
                <button disabled={busy || !!review.signed || review.report.account.index === undefined} onClick={sign}>Sign with Ledger</button>
                <button className={styles.primary} disabled={busy || !review.signed} onClick={publish}>Publish reviewed transaction</button></div>
            <small>Signing requires approval on Ledger. Publishing is a separate action. Rejected or failed transactions stop here.</small>
            {busy && <p className={styles.status} role="status">{status}</p>}
            {error && <p className={styles.error} role="alert">{error}</p>}
        </section>}
        {receipts.length > 0 && <section className={styles.panel}><h2>Submitted transactions</h2><button disabled={busy} onClick={checkReceipts}>Check confirmations</button><p>Open each transaction to confirm execution, then refresh its account.</p>{receipts.map(r => <p key={r.id}><a href={explorer(r.id)} target="_blank" rel="noopener noreferrer">{r.title} · {r.id}</a><small>{r.status || 'Submitted; confirmation not yet checked'}</small>{r.bridge && <small>Waves status only. <a href="https://bridge.pepe.team/explorer" target="_blank" rel="noopener noreferrer">Check Ethereum delivery in PepeBridge ↗</a></small>}</p>)}</section>}
        <footer>Coverage is bounded by the scanned account range, history depth and supported protocols. Cooldowns, debt, custom scripts and assets without liquidity can prevent a complete exit. No account is labelled fully swept automatically.</footer>
    </div></main>;
}
