require("dotenv").config({ quiet: true });
const { ethers } = require("ethers");

const IUniswapV3PoolABI = [
	"function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)",
	"function liquidity() view returns (uint128)",
	"function fee() view returns (uint24)",
	"function token0() view returns (address)",
	"function token1() view returns (address)",
];

const IERC20MetadataABI = [
	"function symbol() view returns (string)",
	"function decimals() view returns (uint8)",
];

// QuoterV2 (Uniswap v3-periphery)
const IQuoterV2ABI = [
	// returns (amountOut, sqrtPriceX96After, initializedTicksCrossed, gasEstimate)
	"function quoteExactInputSingle(tuple(address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96) params) returns (uint256,uint160,uint32,uint256)",
];

const Q96 = 2n ** 96n;
const MIN_SQRT_RATIO = 4295128739n;
const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

function parseBlockTag(raw) {
	if (!raw || raw === "latest") return "latest";
	const n = Number(raw);
	if (!Number.isFinite(n) || n <= 0) return "latest";
	return n;
}
function bi(x) { return BigInt(x.toString()); }
function fmt(x, dec) { return ethers.formatUnits(x, dec); }
function ceilDiv(a, b) { return (a + (b - 1n)) / b; }
function isqrt(n) {
	if (n < 2n) return n;
	let x0 = n, x1 = (x0 + 1n) >> 1n;
	while (x1 < x0) { x0 = x1; x1 = (x1 + n / x1) >> 1n; }
	return x0;
}

// no-cross estimate
function amount1NoCross(L, sqrtP, sqrtQ) {
	if (sqrtQ < sqrtP) throw new Error("amount1NoCross expects sqrtQ>=sqrtP");
	return ceilDiv(BigInt(L) * (sqrtQ - sqrtP), Q96);
}
function amount0NoCross(L, sqrtP, sqrtQ) {
	if (sqrtQ > sqrtP) throw new Error("amount0NoCross expects sqrtQ<=sqrtP");
	// ceil( (L<<96) * (sqrtP - sqrtQ) / (sqrtP*sqrtQ) )
	const diff = sqrtP - sqrtQ;
	const num = (BigInt(L) << 96n) * diff;
	const den = sqrtP * sqrtQ;
	return ceilDiv(num, den);
}

async function main() {
	const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";
	const POOL_ADDRESS = process.env.POOL_ADDRESS || "0x4e68Ccd3E89f51C3074ca5072bbAC773960dFa36";
	const QUOTER_ADDRESS = process.env.QUOTER_ADDRESS || "0xdAC17F958D2ee523a2206206994597C13D831ec7";

	const MOVE_PCT = Number(process.env.MOVE_PCT || "1");
	const DIRECTION = String(process.env.DIRECTION || "up").toLowerCase();
	const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest");

	if (!RPC_URL) throw new Error("Missing RPC_URL");
	if (!POOL_ADDRESS) throw new Error("Missing POOL_ADDRESS");
	if (!QUOTER_ADDRESS) throw new Error("Missing QUOTER_ADDRESS");
	if (!(MOVE_PCT > 0)) throw new Error("MOVE_PCT must be > 0");
	if (!["up", "down"].includes(DIRECTION)) throw new Error('DIRECTION must be "up" or "down"');

	const provider = new ethers.JsonRpcProvider(RPC_URL);
	const pool = new ethers.Contract(POOL_ADDRESS, IUniswapV3PoolABI, provider);
	const quoter = new ethers.Contract(QUOTER_ADDRESS, IQuoterV2ABI, provider);

	const [slot0, L0, feePips, token0Addr, token1Addr] = await Promise.all([
		pool.slot0({ blockTag: BLOCK_TAG }),
		pool.liquidity({ blockTag: BLOCK_TAG }),
		pool.fee({ blockTag: BLOCK_TAG }),
		pool.token0({ blockTag: BLOCK_TAG }),
		pool.token1({ blockTag: BLOCK_TAG }),
	]);

	const t0 = new ethers.Contract(token0Addr, IERC20MetadataABI, provider);
	const t1 = new ethers.Contract(token1Addr, IERC20MetadataABI, provider);
	const [sym0, dec0, sym1, dec1] = await Promise.all([
		t0.symbol({ blockTag: BLOCK_TAG }),
		t0.decimals({ blockTag: BLOCK_TAG }),
		t1.symbol({ blockTag: BLOCK_TAG }),
		t1.decimals({ blockTag: BLOCK_TAG }),
	]);

	const sqrtP0 = bi(slot0.sqrtPriceX96);
	const L = bi(L0);

	const factor = (DIRECTION === "up") ? (1 + MOVE_PCT / 100) : (1 - MOVE_PCT / 100);
	if (!(factor > 0)) throw new Error("Invalid factor");

	const fScaled = BigInt(Math.round(factor * 1e18));
	const sScaled = isqrt(fScaled); // sqrt(f)*1e9
	const sqrtPtarget = (sqrtP0 * sScaled) / (10n ** 9n);

	const sqrtLimitMin = MIN_SQRT_RATIO + 1n;
	const sqrtLimitMax = MAX_SQRT_RATIO - 1n;
	if (sqrtPtarget <= sqrtLimitMin || sqrtPtarget >= sqrtLimitMax) {
		throw new Error("Target sqrt out of bounds");
	}

	// Choose swap direction for price(token1/token0)
	// up => token1 in, token0 out
	// down => token0 in, token1 out
	const tokenIn = (DIRECTION === "up") ? token1Addr : token0Addr;
	const tokenOut = (DIRECTION === "up") ? token0Addr : token1Addr;
	const symIn = (DIRECTION === "up") ? sym1 : sym0;
	const symOut = (DIRECTION === "up") ? sym0 : sym1;
	const decIn = (DIRECTION === "up") ? dec1 : dec0;
	const decOut = (DIRECTION === "up") ? dec0 : dec1;

	// Phase 1: no-cross estimate
	let estIn;
	if (DIRECTION === "up") {
		estIn = amount1NoCross(L, sqrtP0, sqrtPtarget); // token1 in
	} else {
		estIn = amount0NoCross(L, sqrtP0, sqrtPtarget); // token0 in
	}

	// Quoter call helper: returns sqrtAfter, amountOut, ticksCrossed
	async function quote(amountIn) {
		const params = {
			tokenIn,
			tokenOut,
			amountIn,
			fee: Number(feePips),
			sqrtPriceLimitX96: 0, // no limit
		};
		const [amountOut, sqrtAfter, ticksCrossed, gasEst] =
			await quoter.quoteExactInputSingle(params, { blockTag: BLOCK_TAG });
		return {
			amountOut: bi(amountOut),
			sqrtAfter: bi(sqrtAfter),
			ticksCrossed: Number(ticksCrossed),
			gasEst: bi(gasEst),
		};
	}

	function reached(sqrtAfter) {
		return (DIRECTION === "up") ? (sqrtAfter >= sqrtPtarget) : (sqrtAfter <= sqrtPtarget);
	}

	// Phase 2: bracket then binary search around estimate (Quoter handles crossings internally)
	let lo = 0n;
	let hi = estIn > 0n ? estIn : 1n;

	let qHi = await quote(hi);
	while (!reached(qHi.sqrtAfter)) {
		lo = hi;
		hi *= 2n;
		qHi = await quote(hi);
		// safety cap
		if (hi > 10n ** 45n) throw new Error("Unable to bracket target; hi exploded.");
	}

	// Binary search
	for (let i = 0; i < 40; i++) {
		const mid = (lo + hi) / 2n;
		if (mid === lo) break;
		const qMid = await quote(mid);
		if (reached(qMid.sqrtAfter)) {
			hi = mid;
			qHi = qMid;
		} else {
			lo = mid;
		}
	}

	// Final quote at hi
	const q = qHi;

	console.log("--- Uniswap v3 (Two-phase estimate + Quoter refine) ---");
	console.log(`pool:     ${POOL_ADDRESS}`);
	console.log(`quoter:   ${QUOTER_ADDRESS}`);
	console.log(`blockTag: ${BLOCK_TAG}`);
	console.log(`fee:      ${feePips} (1e-6)`);
	console.log(`target:   price(token1/token0) ${DIRECTION} ~${MOVE_PCT}%`);
	console.log(`estIn:    ${fmt(estIn, decIn)} ${symIn}`);
	console.log("");
	console.log("--- Result (Uniswap-like) ---");
	console.log(`tokenIn  ≈ ${fmt(hi, decIn)} ${symIn}`);
	console.log(`tokenOut ≈ ${fmt(q.amountOut, decOut)} ${symOut}`);
	console.log(`ticksCrossed (quoter): ${q.ticksCrossed}`);
	console.log(`sqrtAfter:  ${q.sqrtAfter.toString()}`);
	console.log(`sqrtTarget: ${sqrtPtarget.toString()}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
