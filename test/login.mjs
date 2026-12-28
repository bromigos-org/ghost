// Loaded before a program (node --import): the login is GHOST_TEST_LOGIN, whatever the machine says.
import os from "node:os"
import { syncBuiltinESMExports } from "node:module"

const here = os.userInfo
os.userInfo = (options) => ({ ...here(options), username: process.env.GHOST_TEST_LOGIN })
syncBuiltinESMExports()
