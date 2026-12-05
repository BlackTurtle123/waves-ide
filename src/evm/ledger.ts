// @ts-ignore Ledger's pinned WebUSB package ships Flow rather than TypeScript types.
import TransportWebUSB from '@ledgerhq/hw-transport-webusb';
import {Buffer} from 'buffer';
import {libs} from '@waves/waves-transactions';
import {EvmAccount, addressValid} from './data';
export type PathFamily = 'live' | 'bip44' | 'legacy';
export const PATH_NAMES: {[key in PathFamily]: string} = {live: 'Ledger Live', bip44: 'BIP44 / MetaMask', legacy: 'Legacy / MEW'};
export function evmPaths(start: number, end: number, families: PathFamily[]): string[] {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > 10000 || end - start >= 1000 || !families.length) throw new Error('Choose an index range of at most 1,000 and at least one path family.');
    const paths: string[] = [];
    for (let i = start; i <= end; i++) for (const family of families) {
        if (!(family in PATH_NAMES)) throw new Error('Unsupported address path.');
        paths.push(family === 'live' ? `44'/60'/${i}'/0/0` : family === 'bip44' ? `44'/60'/0'/0/${i}` : `44'/60'/0'/${i}`);
    }
    return Array.from(new Set(paths));
}
export function encodePath(path: string): Buffer {
    if (!/^44'\/60'\/[0-9'\/]+$/.test(path)) throw new Error('Invalid Ethereum derivation path.');
    const parts = path.split('/'); if (parts.length > 10) throw new Error('Invalid path length.');
    const b = Buffer.alloc(1 + parts.length * 4); b[0] = parts.length;
    parts.forEach((p, i) => {if (!/^\d+'?$/.test(p)) throw new Error('Invalid path index.'); const n = Number(p.replace("'", '')); if (!Number.isSafeInteger(n) || n < 0 || n >= 0x80000000) throw new Error('Invalid path index.'); b.writeUInt32BE(n + (p.endsWith("'") ? 0x80000000 : 0), 1 + i * 4);});
    return b;
}
export function decodeAddress(response: Buffer, path: string): EvmAccount {
    if (response.length !== 109 || response[0] !== 65 || response[1] !== 4 || response[66] !== 40 || response.readUInt16BE(107) !== 0x9000) throw new Error('Unexpected Ledger Ethereum address response. Open the Ethereum app.');
    const address = '0x' + response.slice(67, 107).toString('ascii').toLowerCase();
    const derived = '0x' + Buffer.from(libs.crypto.keccak(response.slice(2, 66))).slice(-20).toString('hex');
    if (!addressValid(address) || address !== derived) throw new Error('Ledger address does not match its public key.');
    return {address, paths: [path]};
}
export async function indexEvm(paths: string[], found: (a: EvmAccount) => void, progress: (text: string) => void, signal: AbortSignal, beforeOpen: () => Promise<void> = () => Promise.resolve()): Promise<void> {
    if (!(navigator as any).usb) throw new Error('Ledger USB needs Chrome/Edge in a secure browser context. You can scan pasted addresses here.');
    // Open the chooser within the user gesture. Only the public-address APDU is
    // supported: LedgerHQ hw-app-eth getAddress, E0 02, no display/chain code.
    const device = await (navigator as any).usb.requestDevice({filters: [{vendorId: 0x2c97}]});
    await beforeOpen();
    if (signal.aborted) throw new Error('Indexing stopped.');
    const transport = await TransportWebUSB.open(device); transport.setExchangeTimeout(45000);
    try {
        for (let i = 0; i < paths.length; i++) {
            if (signal.aborted) throw new Error('Indexing stopped; discovered addresses were saved.');
            progress(`Indexing ${i + 1}/${paths.length}: m/${paths[i]}. Keep Ethereum open on Ledger.`);
            const response = await transport.send(0xe0, 0x02, 0x00, 0x00, encodePath(paths[i]));
            found(decodeAddress(response, paths[i]));
        }
    } finally {await transport.close().catch(() => undefined);}
}
