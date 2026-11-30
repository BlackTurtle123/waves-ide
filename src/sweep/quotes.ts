import {Asset, NoPuzzleRoute, Quote} from './data';

export type QuoteCheck = {status: 'quoted'; quote: Quote} | {status: 'no-route' | 'error'; message: string};
export interface QuoteContext {address: string; output: string; slippage: string; reserve: string; available: string;}
export interface QuoteInventory {context: QuoteContext; assets: Asset[];}
export type QuoteCache = {[key: string]: QuoteCheck};

export function quoteCacheKey(asset: Asset, context: QuoteContext): string {
    return JSON.stringify([context.address, asset.id, context.output, context.slippage,
        asset.id === 'WAVES' ? context.available : asset.balance, asset.id === 'WAVES' ? context.reserve : '']);
}

export function cachedQuoteChecks(inventory: QuoteInventory, cache: QuoteCache): QuoteCache {
    const checks: QuoteCache = {};
    inventory.assets.forEach(asset => {const result = cache[quoteCacheKey(asset, inventory.context)]; if (result) checks[asset.id] = result;});
    return checks;
}

// Only balance changes in the same quote context need incremental work.
// Editing quote settings uses an explicit check, so typing never starts requests.
export function changedQuoteAssets(previous: QuoteInventory | undefined, next: QuoteInventory, cache: QuoteCache): Asset[] {
    if (!previous || previous.context.address !== next.context.address || previous.context.output !== next.context.output ||
        previous.context.slippage !== next.context.slippage || previous.context.reserve !== next.context.reserve) return [];
    return next.assets.filter(asset => {
        if (asset.balance === '0' || asset.nft || asset.id === next.context.output || cache[quoteCacheKey(asset, next.context)]) return false;
        const prior = previous.assets.find(a => a.id === asset.id);
        return !prior || quoteCacheKey(prior, previous.context) !== quoteCacheKey(asset, next.context);
    });
}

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
