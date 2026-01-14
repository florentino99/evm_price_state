const lodash = require("lodash")
const mode = process.env.NODE_ENV
var path = require('path');

if (lodash.isNil(mode) === true) {
    console.error("Cannot found NODE_ENV in enviroment variable")
    process.exit(1)
}

const conf = {
    ethereum: {
       rpc: "http://127.0.0.1:8545/"
    },
    base: {
    },
    bsc: {
    }
}

console.log("Config load from: %s", path.basename(__filename))

module.exports = conf
