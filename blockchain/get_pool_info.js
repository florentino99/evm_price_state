
/**
 * Query pool token info (address, symbol, decimals) for:
 * - UniswapV2 pairs (token0/token1)
 * - UniswapV3 pools (token0/token1)
 * - BalancerV2 pools via Vault.getPoolId() + Vault.getPoolTokens()
 * - Curve pools via coins(i) (fallback underlying_coins(i))
 *
 * Input supports selecting token indices per pool: index: [0,2,...]
 *
 * Usage:
 *   node get_pool_info.cjs
 *
 * Requires:
 *   npm i ethers
 */

const { ethers } = require("ethers");

// ============== CONFIG ==============
const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"; // change if needed
const CHAIN_ID = Number(process.env.CHAIN_ID || 1);

// Ethereum mainnet Balancer Vault (change for other chains)
const BALANCER_V2_VAULT = (process.env.BALANCER_V2_VAULT ||
    "0xBA12222222228d8Ba445958a75a0704d566BF2C8").toLowerCase();

const CONCURRENCY = Number(process.env.CONCURRENCY || 20);

// ============== ABIs ==============
const ERC20_ABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

const UNI_POOL_ABI = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
];

const BAL_POOL_ABI = [
    "function getPoolId() view returns (bytes32)",
];

const BAL_VAULT_ABI = [
    "function getPool(bytes32 poolId) view returns (address pool, uint8 specialization)",
    "function getPoolTokens(bytes32 poolId) view returns (address[] tokens, uint256[] balances, uint256 lastChangeBlock)",
];

const CURVE_POOL_ABI = [
    "function coins(uint256) view returns (address)",
    "function underlying_coins(uint256) view returns (address)",
];

// ============== HELPERS ==============
function norm(a) {
    return String(a || "").toLowerCase();
}

async function safeCall(fn, fallback = null) {
    try {
        return await fn();
    } catch {
        return fallback;
    }
}

function uniq(arr) {
    return Array.from(new Set(arr));
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;

    async function worker() {
        while (true) {
            const idx = i++;
            if (idx >= items.length) return;
            out[idx] = await fn(items[idx], idx);
        }
    }

    const workers = [];
    const n = Math.min(limit, items.length);
    for (let k = 0; k < n; k++) workers.push(worker());
    await Promise.all(workers);
    return out;
}

function sanitizeIndex(index, maxLen) {
    const arr = Array.isArray(index) ? index : [0, 1];
    const cleaned = uniq(arr)
        .map((x) => Number(x))
        .filter((x) => Number.isInteger(x) && x >= 0 && x < maxLen);
    return cleaned;
}

// ============== TOKEN INFO ==============
async function getTokenInfo(provider, tokenAddr) {
    const address = norm(tokenAddr);
    // handle native sentinels (rare)
    if (
        address === "0x0000000000000000000000000000000000000000" ||
        address === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    ) {
        return { address, symbol: "ETH", decimals: 18 };
    }

    const t = new ethers.Contract(address, ERC20_ABI, provider);

    const symbol = await safeCall(async () => {
        const s = await t.symbol();
        return typeof s === "string" ? s : String(s);
    }, "UNKNOWN");

    const decimals = await safeCall(async () => Number(await t.decimals()), null);

    return {
        address,
        symbol: symbol ?? "UNKNOWN",
        decimals: Number.isFinite(decimals) ? decimals : null,
    };
}

// ============== PER-DEX RESOLVERS ==============

// UniswapV2/V3: indices only support [0,1]
async function getUniTokenAddresses(provider, poolAddr) {
    const p = new ethers.Contract(norm(poolAddr), UNI_POOL_ABI, provider);
    const [t0, t1] = await Promise.all([
        safeCall(() => p.token0(), null),
        safeCall(() => p.token1(), null),
    ]);
    return [t0, t1].map(norm).filter((x) => x && x !== "0x");
}

// BalancerV2: poolAddr -> poolId -> tokens[]
async function getBalancerTokenAddresses(provider, vault, poolAddr) {
    const pool = new ethers.Contract(norm(poolAddr), BAL_POOL_ABI, provider);
    const poolId = await safeCall(() => pool.getPoolId(), null);
    if (!poolId) return { poolId: null, tokens: [] };

    const r = await safeCall(() => vault.getPoolTokens(poolId), null);
    const tokens = r && Array.isArray(r.tokens) ? r.tokens.map(norm) : [];
    return { poolId, tokens };
}

// Curve: try coins(i) first, if fails fallback underlying_coins(i)
// (we only fetch by indices requested)
async function getCurveTokenAt(provider, poolAddr, i) {
    const pool = new ethers.Contract(norm(poolAddr), CURVE_POOL_ABI, provider);
    const c = await safeCall(() => pool.coins(i), null);
    if (c) return norm(c);
    const u = await safeCall(() => pool.underlying_coins(i), null);
    return u ? norm(u) : null;
}

// ============== MAIN FUNCTION ==============
/**
 * @param {object} poolList
 * @returns {object} info
 */
async function getPoolInfo(poolList) {
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const vault = new ethers.Contract(BALANCER_V2_VAULT, BAL_VAULT_ABI, provider);

    const out = {
        uniswapV2: [],
        uniswapV3: [],
        balancerV2: [],
        curve: [],
    };

    // ---- UniswapV2
    if (Array.isArray(poolList?.uniswapV2)) {
        const jobs = poolList.uniswapV2.map((p) => async () => {
            const address = norm(p.address);
            const idx = sanitizeIndex(p.index, 2); // only 0/1
            const tokens = await getUniTokenAddresses(provider, address);

            const picked = idx.map((i) => tokens[i]).filter(Boolean);
            const tokenInfos = await Promise.all(picked.map((t) => getTokenInfo(provider, t)));

            return {
                address,
                index: idx,
                tokens: tokenInfos, // ordered by index[] selection
            };
        });

        out.uniswapV2 = await mapLimit(jobs, CONCURRENCY, (fn) => fn());
    }

    // ---- UniswapV3
    if (Array.isArray(poolList?.uniswapV3)) {
        const jobs = poolList.uniswapV3.map((p) => async () => {
            const address = norm(p.address);
            const idx = sanitizeIndex(p.index, 2); // only 0/1
            const tokens = await getUniTokenAddresses(provider, address);

            const picked = idx.map((i) => tokens[i]).filter(Boolean);
            const tokenInfos = await Promise.all(picked.map((t) => getTokenInfo(provider, t)));

            return {
                address,
                index: idx,
                tokens: tokenInfos,
            };
        });

        out.uniswapV3 = await mapLimit(jobs, CONCURRENCY, (fn) => fn());
    }

    // ---- BalancerV2
    if (Array.isArray(poolList?.balancerV2)) {
        const jobs = poolList.balancerV2.map((p) => async () => {
            const address = norm(p.address);
            const { poolId, tokens } = await getBalancerTokenAddresses(provider, vault, address);

            // indices can be any [0..N-1]
            const idx = sanitizeIndex(p.index, tokens.length);

            const picked = idx.map((i) => tokens[i]).filter(Boolean);
            const tokenInfos = await Promise.all(picked.map((t) => getTokenInfo(provider, t)));

            return {
                address,
                poolId,
                index: idx,
                tokensCount: tokens.length,
                tokens: tokenInfos,
            };
        });

        out.balancerV2 = await mapLimit(jobs, CONCURRENCY, (fn) => fn());
    }

    // ---- Curve
    if (Array.isArray(poolList?.curve)) {
        const jobs = poolList.curve.map((p) => async () => {
            const address = norm(p.address);

            // With Curve we often don't know total token length easily.
            // We'll only fetch requested indices and ignore out-of-range implicitly.
            const rawIdx = Array.isArray(p.index) ? uniq(p.index) : [0, 1];
            const idx = rawIdx
                .map((x) => Number(x))
                .filter((x) => Number.isInteger(x) && x >= 0);

            // fetch coin addresses by index (coins/underlying_coins)
            const tokenAddrs = await Promise.all(idx.map((i) => getCurveTokenAt(provider, address, i)));
            const picked = tokenAddrs.filter(Boolean);

            const tokenInfos = await Promise.all(picked.map((t) => getTokenInfo(provider, t)));

            // keep alignment: index[i] corresponds to tokenInfos[i] only if address existed
            // so return a mapping
            const tokensByIndex = [];
            for (let k = 0; k < idx.length; k++) {
                if (tokenAddrs[k]) tokensByIndex.push(tokenInfos[picked.indexOf(tokenAddrs[k])]);
            }

            return {
                address,
                index: idx,
                tokens: tokensByIndex, 
            };
        });

        out.curve = await mapLimit(jobs, CONCURRENCY, (fn) => fn());
    }

    return out;
}


let poolList = {
    uniswapV2: [
        {
            address: "0x64dbbd66dbbafe8fb1e2d3765ba12e40d39daff6",
            index: [0, 1],
        },
    ],
    uniswapV3: [
        {
            address: "0x48da0965ab2d2cbf1c17c09cfb5cbe67ad5b1406",
            index: [0, 1],
        },
    ],
    balancerV2: [
    ],
    curve: [
        {
            address: "0x00836fe54625be242bcfa286207795405ca4fd10",
            index: [0, 1],
        },
    ],
};

module.exports = { getPoolInfo };
