import React, {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {ledgerConnection, ledgerError, ledgerUnavailableReason} from '../../utils/ledger';
import {AccountReport, Asset, ExitAction, Quote, formatUnits, getQuote, inspectAccount, json, minus, prepare,
    prepareTransfer, quoteTemplate, request, scanRange, units} from '../../sweep/data';
import styles from './styles.less';
import {verifyProtocol} from '../../sweep/protocols';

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
interface Review {report: AccountReport; title: string; tx: any; quote?: Quote; signed?: any;}

export default function Sweep() {
    const reviewPanel = useRef<HTMLElement | null>(null);
    const quotePanel = useRef<HTMLDivElement | null>(null);
    const [reports, setReports] = useState<AccountReport[]>([]);
    const [selected, setSelected] = useState('');
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const [start, setStart] = useState(0);
    const [end, setEnd] = useState(29);
    const [range, setRange] = useState('No Ledger range scanned yet');
    const [watch, setWatch] = useState('');
    const [recipient, setRecipient] = useState('');
    const [reserve, setReserve] = useState('0.05');
    const [output, setOutput] = useState('WAVES');
    const [slippage, setSlippage] = useState('1');
    const [quote, setQuote] = useState<{asset: Asset; value: Quote; address: string; outDecimals: number; outName: string}>();
    const [review, setReview] = useState<Review>();
    const [receipts, setReceipts] = useState<{id: string; title: string; status?: string}[]>([]);
    const [showEmpty, setShowEmpty] = useState(false);
    const [historyPages, setHistoryPages] = useState(20);
    const active = reports.find(r => r.account.address === selected);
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
        finally {locked.current = false; if (mounted.current) {setBusy(false); setStatus('');}}
    };
    const connectAndScan = () => run(async signal => {
        setStatus('Unlock Ledger, open Waves, then choose the device.');
        if (!ledgerConnection.getAccounts(87).length) await ledgerConnection.connect(87, cancelled);
        let count = 0;
        setRange(`Scanning indices ${start}–${end}`);
        await scanRange(start, end, index => ledgerConnection.discoverAccounts(index, 87, cancelled),
            async account => {setStatus(`Inspecting Ledger index ${account.index} · ${account.address}`);
                return inspectAccount(account, signal, request(signal), historyPages);}, report => {
                storeReport(report); count++; setRange(`Indices ${start}–${end}: ${count} accounts checked`);
            }, cancelled);
        setRange(`Completed indices ${start}–${end}. Other indices and Ledger passphrases are not covered.`);
    });
    const refresh = (report: AccountReport) => run(async signal => {
        setStatus('Refreshing balances, protocol positions and history…'); setQuote(undefined); setReview(undefined);
        storeReport(await inspectAccount(report.account, signal, request(signal), historyPages));
    });
    const exit = (report: AccountReport, action: ExitAction) => run(async signal => {
        setStatus('Rechecking the position before preparing…'); setReview(undefined);
        const fresh = await inspectAccount(report.account, signal, request(signal), historyPages); storeReport(fresh);
        const current = fresh.actions.find(a => a.id === action.id);
        if (!current) throw new Error('This action is no longer available. The account has been refreshed.');
        const tx = await prepare(fresh.account, current.tx, request(signal));
        setReview({report: fresh, title: current.title + ' · ' + current.detail, tx});
    });
    const transfer = (report: AccountReport, asset: Asset) => run(async signal => {
        setStatus('Checking current balance and transfer fee…'); setReview(undefined);
        const tx = await prepareTransfer(report, asset, recipient.trim(), reserveUnits(reserve), request(signal));
        setReview({report, title: `Transfer ${formatUnits(tx.amount, asset.decimals)} ${asset.name}`, tx});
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
    const sign = () => run(async signal => {
        if (!review || review.signed) return;
        if (review.quote) quoteTemplate(review.quote);
        if (review.tx.dApp) await verifyProtocol(review.tx.dApp, request(signal));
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
        setStatus('Validating the signed transaction against current chain state…');
        const req = request(signal); const validation = await req('/debug/validate', review.signed);
        if (validation.valid !== true) throw new Error(validation.error || 'Node validation failed.');
        setStatus('Publishing the transaction you reviewed…');
        const result = await req('/transactions/broadcast', review.signed);
        if (!result.id) throw new Error('Node did not return a transaction ID. Check the explorer before retrying.');
        setReceipts(old => [{id: result.id, title: review.title}, ...old]); setReview(undefined); setQuote(undefined);
        setStatus('Submitted. Waiting for confirmation…');
        // Refresh is explicit: UTX acceptance does not mean execution succeeded.
    });
    const exportExits = () => run(async signal => {
        const drafts: any[] = [], notices: any[] = [];
        for (const report of reports.filter(r => r.used)) {
            setStatus('Preparing unsigned exits for ' + report.account.address);
            const fresh = await inspectAccount(report.account, signal, request(signal), historyPages); storeReport(fresh);
            notices.push({address: fresh.account.address, issues: fresh.issues, positions: fresh.positions});
            for (const action of fresh.actions) {
                try {
                    drafts.push({sender: fresh.account.address, ledgerIndex: fresh.account.index, title: action.title,
                        detail: action.detail, transaction: await prepare(fresh.account, action.tx, request(signal))});
                } catch (e) {
                    if (signal.aborted) throw e;
                    notices.push({address: fresh.account.address, action: action.title, error: e.message});
                }
            }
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
    });
    const display = reports.filter(r => showEmpty || r.used || r.issues.length > 0);
    return <main className={styles.page}><div className={styles.shell}>
        <nav><Link to="/">← Waves IDE</Link><Link to="/dao">PWR DAO</Link><span>Mainnet · Ledger</span></nav>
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
                <button className={styles.primary} disabled={busy || !!ledgerUnavailableReason()} onClick={connectAndScan}>Connect Ledger & scan</button>
                {busy && <button onClick={() => controller.current?.abort()}>Stop</button>}
            </div>
            {ledgerUnavailableReason() && <p>{ledgerUnavailableReason()}</p>}
            <small>{range}</small>
            <div className={styles.row}><input className={styles.wide} value={watch} disabled={busy} onChange={e => setWatch(e.target.value)} placeholder="Or inspect a mainnet address without connecting" aria-label="Watch address"/>
                <button disabled={busy || !watch.trim()} onClick={() => run(async signal => {setStatus('Inspecting address…'); const r = await inspectAccount({address: watch.trim(), publicKey: ''}, signal, request(signal), historyPages);storeReport(r);setSelected(r.account.address);})}>Inspect address</button>
                <button disabled={busy || !reports.length} onClick={() => save({range, reports, receipts}, 'waves-sweep-inventory.json')}>Export inventory</button>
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
                <section className={styles.panel}><div className={styles.heading}><h2>2 · Unlock funds</h2><button disabled={busy} onClick={() => refresh(active)}>Refresh account</button></div>
                    <Address value={active.account.address}/><small>Checked at block {active.height.toLocaleString()} · {new Date(active.scannedAt).toLocaleTimeString()}</small>
                    {active.actions.map(a => <div className={styles.item} key={a.id}><div><strong>{a.title}</strong><small>{a.detail}</small></div><button disabled={busy} onClick={() => exit(active, a)}>Prepare</button></div>)}
                    {!active.actions.length && <p>No supported exit is currently available. Check locked positions and protocol coverage below.</p>}
                    {active.positions.map(p => <div key={p.dao} className={styles.item}><div><strong>{p.name}</strong><small>{p.status}</small>
                        <span>{formatUnits(p.committed)} committed · {formatUnits(p.withdrawing)} withdrawing</span>
                        {p.withdrawHeight !== undefined && <small>Claim at block {p.withdrawHeight.toLocaleString()}</small>}</div></div>)}
                    <details open><summary>Protocol coverage · {active.issues.length} notices to reconcile</summary>
                        <p>Direct actions cover native WAVES leases, PWR DAO exits/rewards, classic PUZZLE staking, AXLY, PETE/NFT staking, UNIT0, SWOP, WX locks, NSBT/SURF, L2MP, PLUTO and VIRES locks/dividends. Lending markets, LP positions and other protocols still require separate withdrawal adapters.</p>
                        {active.indexed.map((p, i) => <div className={styles.item} key={i}><div><strong>{p.dapp_name || p.dapp}</strong><small>Wscan reports claimable rewards. Match this entry to the available actions; otherwise it needs a separate adapter.</small><Address value={p.dapp}/></div></div>)}
                        {active.issues.map((issue, i) => <p className={styles.warning} key={i}>{issue}</p>)}
                        <h3>Contracts found in transaction history</h3><p>Past interaction does not prove a remaining balance. This list also does not cover positions deposited by other accounts.</p>
                        {active.protocols.map(p => <div key={p}><Address value={p}/></div>)}
                        <a href={`https://wscan.io/${active.account.address}/portfolio`} target="_blank" rel="noopener noreferrer">Cross-check the Wscan portfolio ↗</a>
                    </details>
                </section>
                <section className={styles.panel}><h2>3 · Sell or transfer</h2><p>Refresh after every confirmed withdrawal. Keep WAVES for remaining claims and swaps; transfer the last WAVES only when finished.</p>
                    <div className={styles.row}><label className={styles.wide}>Transfer destination<input value={recipient} disabled={busy} onChange={e => {setRecipient(e.target.value);setReview(undefined);}} placeholder="3P…"/></label>
                        <label>Keep WAVES for fees<input value={reserve} disabled={busy} onChange={e => {setReserve(e.target.value);setQuote(undefined);setReview(undefined);}}/></label></div>
                    <div className={styles.row}><label className={styles.wide}>Puzzle output asset<input value={output} disabled={busy} onChange={e => {setOutput(e.target.value);setQuote(undefined);setReview(undefined);}} placeholder="WAVES or asset ID"/></label>
                        <label>Slippage %<input type="number" min="0" max="5" step="0.1" value={slippage} disabled={busy} onChange={e => {setSlippage(e.target.value);setQuote(undefined);setReview(undefined);}}/></label></div>
                    {active.assets.filter(a => a.balance !== '0').sort((a, b) => a.id === 'WAVES' ? 1 : b.id === 'WAVES' ? -1 : 0).map(a => <div className={styles.item} key={a.id}>
                        <div><strong>{a.name}{a.nft ? ' · NFT' : ''}</strong><small>{a.id}</small><span>{formatUnits(a.balance, a.decimals)}</span></div>
                        <div className={styles.row}><button disabled={busy || a.nft || a.id === output.trim()} onClick={() => quoteAsset(active, a)}>Puzzle quote</button>
                            <button disabled={busy || !recipient.trim()} onClick={() => transfer(active, a)}>Transfer</button></div></div>)}
                    {quote && quote.address === active.account.address && <div className={styles.quote} ref={quotePanel}>
                        <h3>Puzzle Swap quote</h3><p>{formatUnits(quote.value.amountIn, quote.asset.decimals)} {quote.asset.name} → <strong>{formatUnits(quote.value.expectedOut, quote.outDecimals)} {quote.outName}</strong></p>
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
            <p>Fee: {formatUnits(review.tx.fee)} WAVES · Mainnet · Proof slot 1</p>
            <pre>{JSON.stringify(review.signed || review.tx, null, 2)}</pre>
            <div className={styles.row}><button disabled={busy} onClick={() => save(review.signed || review.tx, 'waves-sweep-transaction.json')}>Export JSON</button>
                <button disabled={busy || !!review.signed || review.report.account.index === undefined} onClick={sign}>Sign with Ledger</button>
                <button className={styles.primary} disabled={busy || !review.signed} onClick={publish}>Publish reviewed transaction</button></div>
            <small>Signing requires approval on Ledger. Publishing is a separate action. Rejected or failed transactions stop here.</small>
        </section>}
        {receipts.length > 0 && <section className={styles.panel}><h2>Submitted transactions</h2><button disabled={busy} onClick={checkReceipts}>Check confirmations</button><p>Open each transaction to confirm execution, then refresh its account.</p>{receipts.map(r => <p key={r.id}><a href={explorer(r.id)} target="_blank" rel="noopener noreferrer">{r.title} · {r.id}</a><small>{r.status || 'Submitted; confirmation not yet checked'}</small></p>)}</section>}
        <footer>Coverage is bounded by the scanned account range, history depth and supported protocols. Cooldowns, debt, custom scripts and assets without liquidity can prevent a complete exit. No account is labelled fully swept automatically.</footer>
    </div></main>;
}
