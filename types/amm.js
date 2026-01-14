const SupporedPool = {
    ethereum: ["uniswapV2", "uniswapV2", "balancerV2", "curve"]
}
const quote_asset = {
    ethereum: {
        "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": 1,
        "0xdac17f958d2ee523a2206206994597c13d831ec7": 2,
        "0x6b175474e89094c44da98b954eedeac495271d0f": 3,
        "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": 4
    }
}
const init_assets = {
    ethereum : {
        "0x1a7e4e63778B4f12a199C062f3eFdD288afCBce8": "agEUR",
        "0x0100546f2cd4c9d97f798ffc9755e47865ff7ee6": "ALETH",
        "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf": "CBBTC",
        "0xBe9895146f7AF43049ca1c1AE358B0541Ea49704": "CBETH",
        "0xD533a949740bb3306d119CC777fa900bA034cd52": "CRV",
        "0xcCcc62962d17b8914c62D74FfB843d73B2a3cccC": "CUSD",
        "0xaD55aebc9b8c03FC43cd9f62260391c13c23e7c0": "CUSDO",
        "0xA35b1B31Ce002FBF2058D22F30f95D405200A15b": "ETHx",
        "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c": "EURC",
        "0xbf5495Efe5DB9ce00f80364C8B423567e58d2110": "EZETH",
        "0x3432B6A60D23Ca0dFCa7761B7ab56459D9C964D0": "FRAX",
        "0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f": "GHO",
        "0x8236a87084f8B84306f72007F36F2618A5634494": "LBTC",
        "0x8c1BEd5b9a0928467c9B1341Da1D7BD5e10b6549": "LSETH",
        "0x8292Bb45bf1Ee4d140127049757C2E0fF06317eD": "RLUSD",
        "0x5f98805a4e8be255a32880fdec7f6728c6568ba0": "LUSD",
        "0xd5F7838F5C461fefF7FE49ea5ebaF7728bB0ADfa": "mETH"

    },
    bsc: {
        "0x250632378E573c6Be1AC2f97Fcdf00515d0Aa91B": "BETH",
        "0x0782b6d8c4551b9760e74c0545a9bcd90bdc41e5": "LISUSD",

    },
    base: {
        "0x9e6a46f294bb67c20f1d1e7afb0bbef614403b55": "MAG7.SSI",
    }
}

function getTargetCoinFromPool(chain, token0Address, token1Address){
    let token0Index = quote_asset[chain][token0Address.toLowerCase()]
    let token1Index = quote_asset[chain][token1Address.toLowerCase()]
    if (!token0Index && !token1Index){
        return null
    }
    if (token0Index > 0 && !token1Index){
        return token1Index
    }
    if (token1Index > 0 && !token0Index){
        return token0Index
    }

    if (token0Index > 0 && token1Index > 0){
        if (token0Index < token1Index){
            return token1Address
        }
        if (token0Index > token1Index){
            return token0Address
        }
    }
    return null
}

module.exports = {
    quote_asset,
    init_assets,
    SupporedPool,
    getTargetCoinFromPool
}