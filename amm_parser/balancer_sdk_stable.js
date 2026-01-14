const { BalancerSDK, Network } = require('@balancer-labs/sdk');
const { ethers } = require('ethers');

async function getStablePoolDepth(poolAddress, tokenInAddr, tokenOutAddr) {
    // 1. Khởi tạo SDK (ví dụ cho mạng Polygon, bạn có thể đổi sang MAINNET)
    const sdk = new BalancerSDK({
        network: Network.MAINNET,
        rpcUrl: 'https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629', 
    });

    // 2. Tìm Pool dựa trên địa chỉ (Address)
    // SDK hỗ trợ tìm kiếm qua phương thức pools.all() hoặc fetching trực tiếp
    const pools = await sdk.pools.where(p => p.address.toLowerCase() === poolAddress.toLowerCase());
    console.log("total pool:", pools.length)
    const pool = pools[0];

    if (!pool) {
        throw new Error("Không tìm thấy thông tin Pool tại địa chỉ này.");
    }

    if (pool.poolType !== 'Stable' && pool.poolType !== 'MetaStable') {
        console.warn("Cảnh báo: Đây không phải Stable Pool, kết quả có thể trượt dốc nhanh hơn.");
    }

    // 3. Chuẩn hóa địa chỉ token
    const tokenIn = pool.tokens.find(t => t.address.toLowerCase() === tokenInAddr.toLowerCase());
    const tokenOut = pool.tokens.find(t => t.address.toLowerCase() === tokenOutAddr.toLowerCase());

    if (!tokenIn || !tokenOut) {
        throw new Error("Token In hoặc Out không tồn tại trong Pool này.");
    }

    // 4. Hàm giả lập Swap để tính toán trượt giá
    const simulateSwap = (amountInFloat) => {
        try {
            const amountInFixed = ethers.utils.parseUnits(amountInFloat.toString(), tokenIn.decimals);
            
            // Tính lượng Out dựa trên thuật toán của SDK
            const { amountOut } = sdk.pools.utils.swapGivenIn({
                pool,
                tokenIn: tokenIn.address,
                tokenOut: tokenOut.address,
                amountIn: amountInFixed
            });

            return parseFloat(ethers.utils.formatUnits(amountOut, tokenOut.decimals));
        } catch (e) {
            return 0;
        }
    };

    // 5. Tính toán Spot Price (Giá tại mức swap cực nhỏ)
    const seedAmount = 0.1; 
    const amountOutSeed = simulateSwap(seedAmount);
    const spotPrice = amountOutSeed / seedAmount;
    const targetPrice = spotPrice * 0.98; // Giả sử tính 2% depth (trượt giá 2%)

    console.log(`Pool: ${pool.name}`);
    console.log(`Spot Price: 1 ${tokenIn.symbol} = ${spotPrice.toFixed(6)} ${tokenOut.symbol}`);

    // 6. Tìm điểm gãy của giá (2% Depth) bằng Binary Search
    let low = 0;
    let high = parseFloat(pool.totalLiquidity) || 10000000; // Giới hạn bởi TVL của Pool
    let depthResult = 0;

    for (let i = 0; i < 1; i++) {
        let mid = (low + high) / 2;
        let currentOut = simulateSwap(mid);
        let effectivePrice = currentOut / mid;

        if (effectivePrice > targetPrice) {
            low = mid;
            depthResult = mid;
        } else {
            high = mid;
        }
    }

    console.log(`-------------------------------------------`);
    console.log(`Độ sâu (2% Slippage Depth):`);
    console.log(`Cần swap khoảng: ${depthResult.toLocaleString()} ${tokenIn.symbol}`);
    console.log(`Để giá trung bình giảm xuống còn: ${targetPrice.toFixed(6)}`);
}

// --- THAM SỐ ĐẦU VÀO ---
const POOL_ADDR = '0x06012d3e970d9a7973037af5526d48571439b5ae'; // Ví dụ Pool v2
const TOKEN_IN = '0x2791bca1f2de4661ed88a30c99a7a9449aa84174';  // USDC
const TOKEN_OUT = '0x8f3cf7ad2900032199112919188a59253e6d14d2'; // DAI

getStablePoolDepth(POOL_ADDR, TOKEN_IN, TOKEN_OUT).catch(console.error);