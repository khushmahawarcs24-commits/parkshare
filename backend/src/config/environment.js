const path = require("node:path");
const fs = require("node:fs");
const dir = process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), ".config");
const external = path.join(dir,"ParkShare","backend.env");
const file = process.env.PARKSHARE_ENV_FILE || (fs.existsSync(external) ? external : path.resolve(__dirname,"../../.env"));
require("dotenv").config({path:file,quiet:true});
