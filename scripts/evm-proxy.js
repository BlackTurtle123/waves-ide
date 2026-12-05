// Server-only configuration. Never include the API key in client assets.
module.exports = function portfolioProxy(accessKey) {
    return {
        target: accessKey ? 'https://pro-openapi.debank.com' : 'https://api.rabby.io',
        changeOrigin: true,
        headers: accessKey ? {AccessKey: accessKey} : {},
        pathRewrite: function(path) {
            const route = path.replace(/^\/evm-api/, '');
            return accessKey ? route.replace('/complex_protocol_list?', '/all_complex_protocol_list?') : route;
        },
        bypass: function(req) {
            if (!req.url || !req.url.startsWith('/evm-api/')) return;
            if (req.method !== 'GET' || !/^\/evm-api\/v1\/user\/(total_balance|complex_protocol_list|token_list)\?/.test(req.url)) return false;
        }
    };
};
