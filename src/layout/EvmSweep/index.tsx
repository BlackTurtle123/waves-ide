import React, {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import styles from '../Sweep/styles.less';
import {api, addressValid, EvmAccount, Report, KNOWN_ADDRESS, inspectEvm, loadEvm, mergeAccount, saveEvm, repaymentMatches} from '../../evm/data';
import {evmPaths, indexEvm, PATH_NAMES, PathFamily} from '../../evm/ledger';
import {EvmProvider, importMetaMask} from '../../evm/metamask';
import {ledgerConnection} from '../../utils/ledger';
const money = (n: number) => n.toLocaleString(undefined, {style: 'currency', currency: 'USD', maximumFractionDigits: 2});
const quantity = (n: number) => n.toLocaleString(undefined, {maximumSignificantDigits: 12});
const portfolio = (address: string) => 'https://debank.com/profile/' + address;
function Address({value}: {value: string}) {return <a className={styles.address} href={portfolio(value)} target="_blank" rel="noopener noreferrer">{value}</a>;}
export default function EvmSweep() {
    const [initial] = useState(loadEvm);
    const [accounts, setAccounts] = useState<EvmAccount[]>(initial.accounts.length ? initial.accounts : [{address: KNOWN_ADDRESS.toLowerCase(), paths: []}]);
    const [reports, setReports] = useState<Report[]>(initial.reports);
    const [first, setFirst] = useState(0), [last, setLast] = useState(49);
    const [families, setFamilies] = useState<PathFamily[]>(['live', 'bip44', 'legacy']);
    const [input, setInput] = useState(''), [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [error, setError] = useState('');
    const [storageFailed, setStorageFailed] = useState(false), [includeUnverified, setIncludeUnverified] = useState(false), [minimum, setMinimum] = useState('1');
    const [provider, setProvider] = useState<EvmProvider>();
    const [selected, setSelected] = useState(initial.accounts.length ? initial.accounts[0].address : KNOWN_ADDRESS.toLowerCase());
    const controller = useRef<AbortController>(), running = useRef(false), mounted = useRef(true);
    const accountRef = useRef(accounts), reportRef = useRef(reports);
    const save = (nextAccounts: EvmAccount[], nextReports: Report[]) => {accountRef.current = nextAccounts; reportRef.current = nextReports; setStorageFailed(!saveEvm(nextAccounts, nextReports));};
    const remember = (a: EvmAccount) => {const next = mergeAccount(accountRef.current, a); save(next, reportRef.current); setAccounts(next);};
    const update = (r: Report) => {if (!mounted.current) return; const next = [...reportRef.current.filter(x => x.address !== r.address), r]; save(accountRef.current, next); setReports(next);};
    useEffect(() => {
        const announced = (event: any) => {const d = event.detail; if (d && d.info && d.info.rdns === 'io.metamask' && d.provider && typeof d.provider.request === 'function') setProvider(d.provider);};
        window.addEventListener('eip6963:announceProvider', announced); window.dispatchEvent(new Event('eip6963:requestProvider'));
        const injected = (window as any).ethereum;
        const candidate = injected && (Array.isArray(injected.providers) ? injected.providers.find((p: any) => p.isMetaMask) : injected.isMetaMask ? injected : undefined);
        if (candidate) setProvider(candidate);
        return () => {mounted.current = false; controller.current?.abort(); window.removeEventListener('eip6963:announceProvider', announced);};
    }, []);
    const run = async (work: (signal: AbortSignal) => Promise<void>) => {
        if (running.current) return;
        running.current = true; controller.current = new AbortController(); setBusy(true); setError('');
        try {await work(controller.current.signal);} catch (e) {if (mounted.current) setError(e.message || String(e));}
        finally {running.current = false; if (mounted.current) {setBusy(false); setStatus('');}}
    };
    const scan = async (list: EvmAccount[], signal: AbortSignal, deep = false) => {
        const req = api(signal);
        for (let i = 0; i < list.length; i++) {
            if (signal.aborted) break;
            setStatus(`Scanning ${i + 1}/${list.length}: ${list[i].address}. Ledger can be disconnected.`);
            try {await inspectEvm(list[i].address, req, update, signal, deep);}
            catch (e) {if (signal.aborted) break; setError(e.message);}
        }
    };
    const index = () => run(async signal => {
        const paths = evmPaths(first, last, families), found: EvmAccount[] = [];
        try {
            setStatus('Open Ethereum on Ledger. Select the device to read public addresses.');
            // Release any Waves connection before opening the Ethereum transport.
            await indexEvm(paths, a => {remember(a); found.push(a);}, setStatus, signal, () => ledgerConnection.disconnect());
        } catch (e) {setError('Ledger indexing: ' + e.message + (found.length ? ' Scanning the addresses already saved.' : ''));}
        if (!signal.aborted && found.length) await scan(found.reduce((all, a) => mergeAccount(all, a), [] as EvmAccount[]), signal);
    });
    const connectMetaMask = () => run(async signal => {
        if (!provider) throw new Error('Open this page in the browser profile with MetaMask installed. Alternatively paste its public addresses.');
        setStatus('Select all accounts you want to scan in MetaMask.');
        const imported = await importMetaMask(provider); imported.forEach(remember); setSelected(imported[0].address);
        await scan(imported, signal);
    });
    const addAddresses = () => run(async signal => {
        const values = input.trim().split(/[\s,;]+/).filter(Boolean);
        if (!values.length || values.some(a => !addressValid(a))) throw new Error('Paste EVM addresses separated by spaces, commas or newlines.');
        const imported = values.reduce((all, address) => mergeAccount(all, {address, paths: []}), [] as EvmAccount[]);
        imported.forEach(remember); setInput(''); setSelected(imported[0].address); await scan(imported, signal);
    });
    const active = reports.find(r => r.address === selected);
    const ranked = accounts.slice().sort((a, b) => (reports.find(r => r.address === b.address)?.total || 0) - (reports.find(r => r.address === a.address)?.total || 0));
    const debtPositions = reports.reduce((list, r) => [...list, ...r.positions.filter(p => p.debt > 0).map(p => ({address: r.address, position: p}))], [] as {address: string; position: Report['positions'][0]}[]).sort((a, b) => b.position.debt - a.position.debt);
    const totalDebt = debtPositions.reduce((sum, p) => sum + p.position.debt, 0);
    const walletEstimate = reports.reduce((sum, r) => sum + r.tokens.filter(t => t.verified && t.amount > 0).reduce((n, t) => n + t.usd, 0), 0);
    const exportInventory = () => {
        const blob = new Blob([JSON.stringify({accounts, reports}, null, 2)], {type: 'application/json'}), url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = 'evm-funds.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    return <main className={styles.page}><div className={styles.shell}>
        <nav><Link to="/">← Waves IDE</Link><Link to="/sweep">Waves sweep</Link><span>EVM · Fund finder</span></nav>
        <header><div className={styles.eyebrow}>FIND FUNDS · PRIORITIZE DEBT</div><h1>Your wallets.<br/><em>Across chains.</em></h1><p>Discover public addresses, find wallet balances and DeFi positions, then identify funds that can help repay loans.</p></header>
        <section className={styles.panel}><h2>1 · Choose accounts</h2>
            <div className={styles.row}><button className={styles.primary} disabled={busy} onClick={connectMetaMask}>Import MetaMask accounts & scan</button><button disabled={busy || !accounts.length} onClick={() => run(s => scan(accounts, s))}>Scan saved accounts</button><button disabled={busy} onClick={exportInventory}>Export inventory</button>{busy && <button onClick={() => controller.current?.abort()}>Stop</button>}</div>
            <small>MetaMask exposes only accounts you select in its connection prompt. Choose all relevant accounts; repeat to add others. No transaction or signature is requested.</small>
            {!provider && <small>MetaMask is not detected here. Open this page in Chrome/Edge with MetaMask, or paste public addresses below.</small>}
            <div className={styles.row}><label className={styles.wide}>Public EVM addresses<textarea style={{width: '100%', minHeight: 65}} value={input} disabled={busy} onChange={e => setInput(e.target.value)} placeholder="0x… — paste one or several addresses"/></label><button disabled={busy || !input.trim()} onClick={addAddresses}>Add addresses & scan</button></div>
            <details><summary>Discover Ledger addresses directly</summary><p>Open the Ethereum app. Indexing reads public addresses only, saves each one immediately, then scans the network. A Ledger timeout keeps the addresses already read.</p>
                <div className={styles.row}><label>First index<input type="number" value={first} min="0" disabled={busy} onChange={e => setFirst(Number(e.target.value))}/></label><label>Last index<input type="number" value={last} min="0" disabled={busy} onChange={e => setLast(Number(e.target.value))}/></label>
                {(Object.keys(PATH_NAMES) as PathFamily[]).map(f => <label key={f}><input type="checkbox" checked={families.includes(f)} disabled={busy} onChange={e => setFamilies(e.target.checked ? [...families, f] : families.filter(v => v !== f))}/>{PATH_NAMES[f]}</label>)}
                <button disabled={busy} onClick={index}>Index Ledger & scan</button></div><small>Default: indices 0–49 across three common Ethereum paths, with duplicates merged. Empty accounts do not stop the scan. Other ranges, coin-specific paths and Ledger passphrases need separate discovery.</small></details>
            <p>{accounts.length} saved public addresses · {reports.length} with results. Public addresses are sent to Rabby’s portfolio service. Saved addresses and estimates stay in this browser.</p>
            {storageFailed && <p className={styles.error}>Browser storage is unavailable or full. Export the inventory before leaving.</p>}
        </section>
        {busy && <p className={styles.status} role="status">{status}</p>}{error && <p className={styles.error} role="alert">{error}</p>}
        <section className={styles.panel}><h2>2 · Repayment inventory</h2><p><strong>{reports.some(r => r.checkedChains.length) ? money(walletEstimate) : 'Not checked'}</strong> estimated wallet tokens · <strong>{reports.some(r => r.complete || r.positions.length) ? money(totalDebt) : 'Not checked'}</strong> reported debt</p>
            <small>Wallet estimates exclude collateral and include only indexer-verified tokens. Prices are not sale quotes. Debt matches below share the same wallet funds; do not add them together as separate repayment budgets. Gas, transfers, liquidity and current loan rules still need checking before repayment.</small>
            {!debtPositions.length && <p>{reports.length ? 'No debt displayed yet. Check scan completion and coverage notices before treating this as debt-free.' : 'Scan accounts to locate loans and repayment tokens.'}</p>}
            {debtPositions.map(({address, position: p}, i) => <div className={styles.item} key={address + ':' + i}><div><strong>{p.protocol} · {p.chain} · {money(p.debt)} debt</strong><Address value={address}/><small>Collateral {money(p.assets)} · Net position {money(p.net)}{p.health !== undefined ? ' · Reported health factor ' + p.health.toFixed(3) : ''}</small>
                {(p.debts || []).map((d, j) => {const matches = repaymentMatches(reports, d); return <div key={j}><p>Owed: {quantity(d.amount)} {d.symbol}</p>{matches.length ? matches.map(m => <small key={m.address}>{quantity(m.amount)} {d.symbol} in <Address value={m.address}/></small>) : <small>No matching repayment token found in scanned wallet balances on {d.chain}.</small>}</div>;})}
                <small>Collateral is already backing debt; it is not counted as free repayment money.</small></div><a href={portfolio(address)} target="_blank" rel="noopener noreferrer">View position ↗</a></div>)}
        </section>
        <div className={styles.workspace}><aside className={styles.panel}><h2>3 · Accounts by value</h2>{ranked.map(a => {const r = reports.find(v => v.address === a.address); return <button key={a.address} className={selected === a.address ? styles.chosen : styles.account} onClick={() => setSelected(a.address)}><strong>{r && r.total !== undefined ? money(r.total) : 'Not checked'}</strong><span style={{overflowWrap:'anywhere'}}>{a.address}</span><small>{a.paths.length ? a.paths.map(p => 'm/' + p).join(' · ') : 'Imported / watch address'}</small><small>{r ? `${r.complete ? 'Checked' : 'Partial'} · ${new Date(r.at).toLocaleString()}` : 'Ready to scan'}</small></button>;})}</aside>
        <div>{active ? <section className={styles.panel}><div className={styles.heading}><h2>Wallet & protocol details</h2><button disabled={busy} onClick={() => run(s => scan(accounts.filter(a => a.address === active.address), s))}>Refresh account</button></div><Address value={active.address}/>
            <p>Indexer net total: {active.total === undefined ? 'Unavailable' : money(active.total)} · {active.chains.length} indexed chains · token lists checked on {active.checkedChains.length}</p><small>Saved estimates from {new Date(active.at).toLocaleString()}. Chain totals include protocol positions and are not all spendable.</small>
            <div className={styles.row}><button disabled={busy} onClick={() => run(s => scan(accounts.filter(a => a.address === active.address), s, true))}>Deep token scan: all indexed chains</button><label>Minimum token value USD<input type="number" min="0" value={minimum} onChange={e => setMinimum(e.target.value)}/></label><label><input type="checkbox" checked={includeUnverified} onChange={e => setIncludeUnverified(e.target.checked)}/> Include unverified tokens</label></div>
            <small>Fast scans read tokens on chains with reported value or positions. Deep scans also check zero-valued chains for unpriced tokens. Set minimum to 0 to show unpriced assets. Coverage is limited to the indexer’s chains/protocols; NFTs, smart-account ownership and off-chain balances are not exhaustively discovered.</small>
            {active.issues.map((v, i) => <p className={styles.warning} key={i}>{v}</p>)}{!active.complete && <p className={styles.warning}>This account scan is incomplete. Missing reads are not zero balances.</p>}
            <h3>Wallet tokens</h3>{active.tokens.filter(t => t.amount > 0 && (includeUnverified || t.verified) && t.usd >= Math.max(0, Number(minimum) || 0)).sort((a, b) => b.usd - a.usd).map(t => <div className={styles.item} key={t.chain + t.id}><div><strong>{t.symbol} · {t.chain}</strong><small>{t.id}</small><span>{quantity(t.amount)}{!t.verified ? ' · Unverified' : ''}</span></div><strong>{money(t.usd)}</strong></div>)}
            <h3>DeFi positions</h3>{active.positions.slice().sort((a, b) => b.net - a.net).map((p, i) => <div className={styles.item} key={i}><div><strong>{p.protocol} · {p.name} · {p.chain}</strong><small>Assets {money(p.assets)} · Debt {money(p.debt)} · Net {money(p.net)}</small>{p.tokens.map((t, j) => <small key={j}>{quantity(t.amount)} {t.symbol}</small>)}{p.updatedAt && <small>Indexer position timestamp: {new Date(p.updatedAt).toLocaleString()}</small>}</div></div>)}
            <details><summary>Exact chain coverage ({active.chains.length})</summary>{active.chains.map(c => <small key={c.id}>{c.name} ({c.chainId}) · {money(c.usd)} · {active.checkedChains.includes(c.id) ? 'token list checked' : 'total only / token list not checked'}</small>)}</details>
        </section> : <section className={styles.panel}><h2>Find funds now</h2><p>Your previously supplied Ethereum address is ready. Click Scan saved accounts, import MetaMask accounts, or discover Ledger addresses.</p></section>}</div></div>
        <footer>This page discovers funds and prepares a repayment inventory. It does not sign, transfer, repay or withdraw assets.</footer>
    </div></main>;
}
