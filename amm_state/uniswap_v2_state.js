/**
 * Uniswap V2 (no-fee) — amount needed to move STATE spot price by 1%.
 *
 * State spot price (out per in): P = reserveOut / reserveIn.
 *
 * If you swap TOKEN_IN -> TOKEN_OUT (you add to reserveIn):
 *   x' = x + dx
 *   y' = x*y / x'
 *   P1 = y'/x' = x*y / (x')^2
 *   => P1 / P0 = x^2 / (x+dx)^2
 *   For DOWN move by 1%: P1 = 0.99 * P0
 *     dx = x * ( 1/sqrt(0.99) - 1 )
 *
 * If you swap TOKEN_OUT -> TOKEN_IN (you add to reserveOut):
 *   y' = y + dy
 *   x' = x*y / y'
 *   P1 / P0 = (y'/y)^2
 *   For UP move by 1%: P1 = 1.01 * P0
 *     dy = y * ( sqrt(1.01) - 1 )
 *
 * This script:
 * - reads reserves at a given block
 * - prints current state spot price
 * - prints amounts to move price by +/- 1%
 *
 * No env vars. Hardcoded inputs below.
 */

const { ethers } = require("ethers");

// =========================
// HARD-CODED INPUTS
// =========================
const RPC_URL = "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"; // replace if you want
const blockTag = "latest";                 // or a block number, e.g. 19000000

// Only required: the Uniswap V2 pair address
const PAIR_ADDRESS = "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc"; // Example: USDC/WETH (Uniswap V2)

// Choose direction:
//  - "sell": token0 -> token1 (push P down)
//  - "buy" : token1 -> token0 (push P up)
const MODE = "sell";

// Percent move (default 1%)
const MOVE_PCT = 1;

// =========================
// ABIs
// =========================
const IUniswapV2PairABI = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
];

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

// =========================
// Math helpers
// =========================

// Integer sqrt for BigInt (floor)
function isqrt(n) {
    if (n < 0n) throw new Error("isqrt only works on non-negative integers");
    if (n < 2n) return n;
    let x0 = n;
    let x1 = (x0 + n / x0) >> 1n;
    while (x1 < x0) {
        x0 = x1;
        x1 = (x0 + n / x0) >> 1n;
    }
    return x0;
}

// price(token1 per token0) in 1e18 fixed, decimals-adjusted
function price1e18(amount1Raw, dec1, amount0Raw, dec0) {
    const ONE = 10n ** 18n;
    const num = amount1Raw * (10n ** BigInt(dec0)) * ONE;
    const den = amount0Raw * (10n ** BigInt(dec1));
    return den === 0n ? 0n : (num / den);
}

// dx0 = r0 * (1/sqrt(r) - 1), where r = P1/P0 < 1
function amountToken0ToMovePriceDown(r0Raw, movePct) {
    const ONE = 10n ** 18n;
    const r = ONE - BigInt(Math.round((movePct / 100) * 1e18)); // 0.99e18
    if (r <= 0n) throw new Error("MOVE_PCT too large for down move");

    const sqrtR = isqrt(r * ONE);                 // sqrt(r) in 1e18
    const factor1e18 = (ONE * ONE) / sqrtR - ONE; // (1/sqrt(r) - 1) in 1e18
    return (r0Raw * factor1e18) / ONE;
}

// dx1 = r1 * (sqrt(r) - 1), where r = P1/P0 > 1
function amountToken1ToMovePriceUp(r1Raw, movePct) {
    const ONE = 10n ** 18n;
    const r = ONE + BigInt(Math.round((movePct / 100) * 1e18)); // 1.01e18
    const sqrtR = isqrt(r * ONE);           // sqrt(r) in 1e18
    const factor1e18 = sqrtR - ONE;         // (sqrt(r) - 1) in 1e18
    return (r1Raw * factor1e18) / ONE;
}

async function uniswapV2Depth(poolAddress, targetToken, blockTag='latest') {
   
    if (!(MOVE_PCT > 0)) return null

    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const pair = new ethers.Contract(poolAddress, IUniswapV2PairABI, provider);

    const [token0Addr, token1Addr] = await Promise.all([
        pair.token0({ blockTag: blockTag }),
        pair.token1({ blockTag: blockTag }),
    ]);

    const [r0, r1] = await pair.getReserves({ blockTag: blockTag });
    const reserve0 = BigInt(r0.toString());
    const reserve1 = BigInt(r1.toString());

    const t0 = new ethers.Contract(token0Addr, IERC20MetadataABI, provider);
    const t1 = new ethers.Contract(token1Addr, IERC20MetadataABI, provider);

    const [[sym0, dec0Raw], [sym1, dec1Raw]] = await Promise.all([
        Promise.all([t0.symbol({ blockTag: blockTag }), t0.decimals({ blockTag: blockTag })]),
        Promise.all([t1.symbol({ blockTag: blockTag }), t1.decimals({ blockTag: blockTag })]),
    ]);

    const dec0 = Number(dec0Raw);
    const dec1 = Number(dec1Raw);

    // Current STATE price P = token1 per token0
    const P0_1e18 = price1e18(reserve1, dec1, reserve0, dec0);
    const P0 = Number(P0_1e18) / 1e18;

    let amountInRaw, tokenInSym, tokenOutSym, directionText, targetText;
   
    if (targetToken.toLowerCase() == token0Addr.toLowerCase()) {
        // token0 -> token1 moves P down by MOVE_PCT%
        amountInRaw = amountToken0ToMovePriceDown(reserve0, MOVE_PCT);
        tokenInSym = sym0;
        tokenOutSym = sym1;
        directionText = `${sym0} -> ${sym1}`;
        targetText = `P1 = ${(1 - MOVE_PCT / 100).toFixed(4)} * P0 (down ${MOVE_PCT}%)`;
        let amountDepth = ethers.formatUnits(amountInRaw, dec0)
        return amountDepth

    } else if (targetToken.toLowerCase() == token1Addr.toLowerCase()){
        // buy: token1 -> token0 moves P up by MOVE_PCT%
        amountInRaw = amountToken1ToMovePriceUp(reserve1, MOVE_PCT);
        tokenInSym = sym1;
        tokenOutSym = sym0;
        directionText = `${sym1} -> ${sym0}`;
        targetText = `P1 = ${(1 + MOVE_PCT / 100).toFixed(4)} * P0 (up ${MOVE_PCT}%)`;
        let amountDepth = ethers.formatUnits(amountInRaw, dec1)
        return amountDepth
    }

    return null
}
async function main(){
    let result = await uniswapV2Depth("0x1f9b4a5ddd586f8471cda36262c52e5872a7d257", "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", 24225193)
    console.log("result", result)
}
main()
module.exports = {
    uniswapV2Depth
}