import {Asset, NoPuzzleRoute, Quote} from './data';

export type QuoteCheck = {status: 'quoted'; quote: Quote} | {status: 'no-route' | 'error'; message: string};

export async function checkAssetQuotes(assets: Asset[], output: string, fetchQuote: (asset: Asset) => Promise<Quote>,
    onResult: (asset: Asset, result: QuoteCheck) => void, stopped: () => boolean): Promise<number> {
    let checked = 0;
    // Sequential requests avoid flooding the public aggregator. Unchecked assets stay visible.
    for (const asset of assets.filter(a => a.balance !== '0' && !a.nft && a.id !== output)) {
        if (stopped()) break;
        let result: QuoteCheck;
        try {result = {status: 'quoted', quote: await fetchQuote(asset)};}
        catch (e) {result = {status: e instanceof NoPuzzleRoute ? 'no-route' : 'error', message: e.message};}
        if (stopped()) break;
        onResult(asset, result); checked++;
    }
    return checked;
}

export function visibleForQuoteFilter(asset: Asset, check: QuoteCheck | undefined, output: string): boolean {
    return asset.id === output || !asset.nft && (!check || check.status !== 'no-route');
}
