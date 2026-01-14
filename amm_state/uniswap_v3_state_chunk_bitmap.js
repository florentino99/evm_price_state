require("dotenv").config({ quiet: true });
const { ethers } = require("ethers");
const LOG = 1

const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";

const IUniswapV3PoolABI = [
    "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)",
    "function liquidity() view returns (uint128)",
    "function fee() view returns (uint24)",
    "function tickSpacing() view returns (int24)",
    "function tickBitmap(int16) view returns (uint256)",
    "function ticks(int24) view returns (uint128 liquidityGross,int128 liquidityNet,uint256,uint256,int56,uint160,uint32,bool)",
    "function token0() view returns (address)",
    "function token1() view returns (address)",
];

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

const Q96 = 2n ** 96n;
const MAX_UINT256 = (1n << 256n) - 1n;

const MIN_TICK = -887272;
const MAX_TICK = 887272;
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
function addFeeUp(amountNoFee, feePips) {
    const DEN = 1_000_000n;
    const f = BigInt(feePips);
    return ceilDiv(amountNoFee * DEN, DEN - f);
}

// ---------- TickMath.getSqrtRatioAtTick (ported) ----------
function getSqrtRatioAtTick(tick) {
    if (tick < MIN_TICK || tick > MAX_TICK) throw new Error("TICK_OUT_OF_RANGE");
    let absTick = tick < 0 ? -tick : tick;

    let ratio =
        (absTick & 0x1) !== 0
            ? 0xfffcb933bd6fad37aa2d162d1a594001n
            : 0x100000000000000000000000000000000n;

    if ((absTick & 0x2) !== 0) ratio = (ratio * 0xfff97272373d413259a46990580e213an) >> 128n;
    if ((absTick & 0x4) !== 0) ratio = (ratio * 0xfff2e50f5f656932ef12357cf3c7fdccn) >> 128n;
    if ((absTick & 0x8) !== 0) ratio = (ratio * 0xffe5caca7e10e4e61c3624eaa0941cd0n) >> 128n;
    if ((absTick & 0x10) !== 0) ratio = (ratio * 0xffcb9843d60f6159c9db58835c926644n) >> 128n;
    if ((absTick & 0x20) !== 0) ratio = (ratio * 0xff973b41fa98c081472e6896dfb254c0n) >> 128n;
    if ((absTick & 0x40) !== 0) ratio = (ratio * 0xff2ea16466c96a3843ec78b326b52861n) >> 128n;
    if ((absTick & 0x80) !== 0) ratio = (ratio * 0xfe5dee046a99a2a811c461f1969c3053n) >> 128n;
    if ((absTick & 0x100) !== 0) ratio = (ratio * 0xfcbe86c7900a88aedcffc83b479aa3a4n) >> 128n;
    if ((absTick & 0x200) !== 0) ratio = (ratio * 0xf987a7253ac413176f2b074cf7815e54n) >> 128n;
    if ((absTick & 0x400) !== 0) ratio = (ratio * 0xf3392b0822b70005940c7a398e4b70f3n) >> 128n;
    if ((absTick & 0x800) !== 0) ratio = (ratio * 0xe7159475a2c29b7443b29c7fa6e889d9n) >> 128n;
    if ((absTick & 0x1000) !== 0) ratio = (ratio * 0xd097f3bdfd2022b8845ad8f792aa5825n) >> 128n;
    if ((absTick & 0x2000) !== 0) ratio = (ratio * 0xa9f746462d870fdf8a65dc1f90e061e5n) >> 128n;
    if ((absTick & 0x4000) !== 0) ratio = (ratio * 0x70d869a156d2a1b890bb3df62baf32f7n) >> 128n;
    if ((absTick & 0x8000) !== 0) ratio = (ratio * 0x31be135f97d08fd981231505542fcfa6n) >> 128n;
    if ((absTick & 0x10000) !== 0) ratio = (ratio * 0x9aa508b5b7a84e1c677de54f3e99bc9n) >> 128n;
    if ((absTick & 0x20000) !== 0) ratio = (ratio * 0x5d6af8dedb81196699c329225ee604n) >> 128n;
    if ((absTick & 0x40000) !== 0) ratio = (ratio * 0x2216e584f5fa1ea926041bedfe98n) >> 128n;
    if ((absTick & 0x80000) !== 0) ratio = (ratio * 0x48a170391f7dc42444e8fa2n) >> 128n;

    if (tick > 0) ratio = MAX_UINT256 / ratio;

    const rShift = ratio >> 32n;
    const rRem = ratio & ((1n << 32n) - 1n);
    return rRem === 0n ? rShift : (rShift + 1n);
}

// ---------- Amount deltas ----------
function amount1Delta(L, sqrtA, sqrtB) {
    if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
    return ceilDiv(BigInt(L) * (sqrtB - sqrtA), Q96);
}
function amount0Delta(L, sqrtA, sqrtB) {
    if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
    const diff = sqrtB - sqrtA;
    const num = (BigInt(L) << 96n) * diff;
    const den = sqrtB * sqrtA;
    return ceilDiv(num, den);
}

// ---------- Tick compression helpers ----------
function divFloor(a, b) {
    let q = a / b;
    let r = a % b;
    if (r !== 0n && ((r > 0n) !== (b > 0n))) q -= 1n;
    return q;
}
function compressTick(tick, tickSpacing) {
    return Number(divFloor(BigInt(tick), BigInt(tickSpacing)));
}
function wordPosOf(comp) { return Math.trunc(comp / 256); }
function bitPosOf(comp) {
    let m = comp % 256;
    if (m < 0) m += 256;
    return m;
}
function msb256(x) { let r = 0; let v = x; while (v > 1n) { v >>= 1n; r++; } return r; }
function lsb256(x) { let r = 0; let v = x; while ((v & 1n) === 0n) { v >>= 1n; r++; } return r; }

async function uniswapV3Depth(poolAddress, targetToken, blockTag = 'latest') {
    let time1 = Date.now();
    const MOVE_PCT = 1
    const DIRECTION = "up"
    const blockTag = parseBlockTag(process.env.BLOCK_NUMBER || "latest");
    const LOG = "0"

    if (!RPC_URL) throw new Error("Missing RPC_URL");
    if (!poolAddress) return null
    if (!(MOVE_PCT > 0)) return null
   
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const pool = new ethers.Contract(poolAddress, IUniswapV3PoolABI, provider);

    const [token0Addr, token1Addr, slot0, L0, feePips, tickSpacing] = await Promise.all([
        pool.token0({ blockTag: blockTag }),
        pool.token1({ blockTag: blockTag }),
        pool.slot0({ blockTag: blockTag }),
        pool.liquidity({ blockTag: blockTag }),
        pool.fee({ blockTag: blockTag }),
        pool.tickSpacing({ blockTag: blockTag }),
    ]);

    const t0 = new ethers.Contract(token0Addr, IERC20MetadataABI, provider);
    const t1 = new ethers.Contract(token1Addr, IERC20MetadataABI, provider);
    const [sym0, dec0, sym1, dec1] = await Promise.all([
        t0.symbol({ blockTag: blockTag }),
        t0.decimals({ blockTag: blockTag }),
        t1.symbol({ blockTag: blockTag }),
        t1.decimals({ blockTag: blockTag }),
    ]);

    const sqrtP0 = bi(slot0.sqrtPriceX96);
    const tick0 = Number(slot0.tick);
    let L = bi(L0);

    const factor = (DIRECTION === "up") ? (1 + MOVE_PCT / 100) : (1 - MOVE_PCT / 100);
    if (!(factor > 0)) throw new Error("Invalid factor");

    // sqrt(factor) approx via 1e18 scaling
    const fScaled = BigInt(Math.round(factor * 1e18));
    const sScaled = isqrt(fScaled); // sqrt(f*1e18) => sqrt(f)*1e9
    const sqrtPtarget = (sqrtP0 * sScaled) / (10n ** 9n);

    const sqrtLimitMin = MIN_SQRT_RATIO + 1n;
    const sqrtLimitMax = MAX_SQRT_RATIO - 1n;
    if (sqrtPtarget <= sqrtLimitMin || sqrtPtarget >= sqrtLimitMax) {
        throw new Error("Target sqrt out of bounds");
    }

    // Uniswap direction:
    // price(token1/token0) up => tick increases => token1 in (zeroForOne=false)
    // price down => token0 in (zeroForOne=true)
    const zeroForOne = (DIRECTION === "down");

    let sqrtP = sqrtP0;
    let tick = tick0;

    let amountInNoFee = 0n;
    let amountOut = 0n;
    let crossCount = 0;

    // Caches
    const bitmapCache = new Map();   // key: wordPos -> uint256
    const tickInfoCache = new Map(); // key: tick -> {liquidityNet}

    async function getBitmap(wordPos) {
        if (bitmapCache.has(wordPos)) return bitmapCache.get(wordPos);
        const v = bi(await pool.tickBitmap(wordPos, { blockTag: blockTag }));
        bitmapCache.set(wordPos, v);
        return v;
    }
    async function getLiquidityNet(t) {
        const key = String(t);
        if (tickInfoCache.has(key)) return tickInfoCache.get(key);
        const ti = await pool.ticks(t, { blockTag: blockTag });
        const ln = BigInt(ti.liquidityNet.toString());
        tickInfoCache.set(key, ln);
        return ln;
    }

    // Iterate by WORD: find next initialized tick *within the current word* first; only when exhausted move word.
    while (sqrtP !== sqrtPtarget) {
        const comp = compressTick(tick, Number(tickSpacing));
        let wordPos = wordPosOf(comp);
        let bitPos = bitPosOf(comp);

        if (zeroForOne) {
            // going left: want initialized ticks <= current bitPos in this word, then previous word, etc.
            while (true) {
                const bitmap = await getBitmap(wordPos);
                // bits 0..bitPos
                const mask = (1n << BigInt(bitPos + 1)) - 1n;
                let candidates = bitmap & mask;

                if (candidates === 0n) {
                    wordPos -= 1;
                    bitPos = 255;
                    continue;
                }

                // Chunk: consume candidates from MSB downwards in this word
                while (candidates !== 0n) {
                    const msb = msb256(candidates);
                    const nextComp = wordPos * 256 + msb;
                    const nextTick = nextComp * Number(tickSpacing);
                    const sqrtAt = getSqrtRatioAtTick(nextTick);

                    const sqrtQ = (sqrtAt < sqrtPtarget) ? sqrtPtarget : sqrtAt;

                    // move sqrtP -> sqrtQ with current L
                    const dx = amount0Delta(L, sqrtQ, sqrtP);
                    const dy = amount1Delta(L, sqrtQ, sqrtP);
                    amountInNoFee += dx; // token0 in
                    amountOut += dy;     // token1 out
                    sqrtP = sqrtQ;

                    if (sqrtP === sqrtAt) {
                        // crossed initialized tick
                        const liquidityNet = await getLiquidityNet(nextTick);
                        if (LOG) {
                            console.log("--- Tick crossed ---");
                            console.log(`crossedTick: ${nextTick}`);
                            console.log(`liquidityNet: ${liquidityNet.toString()}`);
                            console.log(`L before: ${L.toString()}`);
                        }
                        // moving left: L = L - liquidityNet
                        L = L - liquidityNet;
                        if (LOG) console.log(`L after:  ${L.toString()}\n`);
                        crossCount++;
                        tick = nextTick - 1;

                        // clear this bit and continue with remaining candidates in same word
                        candidates = candidates & ~(1n << BigInt(msb));

                        // If reached target inside this step, stop
                        if (sqrtP === sqrtPtarget) break;
                    } else {
                        // reached target inside the range, stop all
                        candidates = 0n;
                        break;
                    }
                }
                break; // done with this word (or reached target)
            }
        } else {
            // going right: want initialized ticks > current bitPos in this word, then next word, etc.
            while (true) {
                const bitmap = await getBitmap(wordPos);
                const maskLow = (1n << BigInt(bitPos + 1)) - 1n; // 0..bitPos
                let candidates = bitmap & (MAX_UINT256 ^ maskLow); // bitPos+1..255

                if (candidates === 0n) {
                    wordPos += 1;
                    bitPos = -1; // so next mask includes full word
                    continue;
                }

                // Chunk: consume candidates from LSB upwards in this word
                while (candidates !== 0n) {
                    const lsb = lsb256(candidates);
                    const nextComp = wordPos * 256 + lsb;
                    const nextTick = nextComp * Number(tickSpacing);
                    const sqrtAt = getSqrtRatioAtTick(nextTick);

                    const sqrtQ = (sqrtAt > sqrtPtarget) ? sqrtPtarget : sqrtAt;

                    // token1 in, token0 out
                    const dy = amount1Delta(L, sqrtP, sqrtQ);
                    const dx = amount0Delta(L, sqrtP, sqrtQ);
                    amountInNoFee += dy;
                    amountOut += dx;
                    sqrtP = sqrtQ;

                    if (sqrtP === sqrtAt) {
                        const liquidityNet = await getLiquidityNet(nextTick);
                        if (LOG) {
                            console.log("--- Tick crossed ---");
                            console.log(`crossedTick: ${nextTick}`);
                            console.log(`liquidityNet: ${liquidityNet.toString()}`);
                            console.log(`L before: ${L.toString()}`);
                        }
                        // moving right: L = L + liquidityNet
                        L = L + liquidityNet;
                        if (LOG) console.log(`L after:  ${L.toString()}\n`);
                        crossCount++;
                        tick = nextTick;

                        // clear this bit and continue
                        candidates = candidates & ~(1n << BigInt(lsb));

                        if (sqrtP === sqrtPtarget) break;
                    } else {
                        candidates = 0n;
                        break;
                    }
                }
                break;
            }
        }

        if (sqrtP === sqrtPtarget) break;
    }

    const amountInUser = addFeeUp(amountInNoFee, feePips);

    const tokenInSym = zeroForOne ? sym0 : sym1;
    const tokenInDec = zeroForOne ? dec0 : dec1;
    const tokenOutSym = zeroForOne ? sym1 : sym0;
    const tokenOutDec = zeroForOne ? dec1 : dec0;
    if (LOG){
        console.log("--- Uniswap v3 (chunked bitmap, tick-cross) ---");
        console.log(`pool:      ${poolAddress}`);
        console.log(`blockTag:  ${blockTag}`);
        console.log(`fee:       ${feePips} (1e-6), tickSpacing=${tickSpacing}`);
        console.log(`tick0:     ${tick0}`);
        console.log(`target:    price(token1/token0) ${DIRECTION} ~${MOVE_PCT}%`);
        console.log(`crossCount:${crossCount}`);
        console.log("");
        console.log("--- Result ---");
        console.log(`tokenIn  ≈ ${fmt(amountInUser, tokenInDec)} ${tokenInSym}   (user, incl fee)`);
        console.log(`tokenIn  ≈ ${fmt(amountInNoFee, tokenInDec)} ${tokenInSym}   (effective, excl fee)`);
        console.log(`tokenOut ≈ ${fmt(amountOut, tokenOutDec)} ${tokenOutSym}`);
        let time2 = Date.now();
        console.log("finish time", time2 - time1 )
    }
    if (targetToken == token0Addr){
        return amountInUser
    }else if (targetToken == token1Addr){
        return amountOut
    }
}

module.exports = {
    uniswapV3Depth
}
