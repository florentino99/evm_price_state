const lodash = require("lodash")
const mode = process.env.NODE_ENV
var path = require('path');

if (lodash.isNil(mode) === true) {
    console.error("Cannot found NODE_ENV in enviroment variable")
    process.exit(1)
}

const conf = {
    ethereum: {
       rpc: "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629/"
    },
    base: {
    },
    bsc: {
    }
}

console.log("Config load from: %s", path.basename(__filename))

module.exports = conf
