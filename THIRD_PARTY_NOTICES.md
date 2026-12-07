# Third-party notices

ghost is under MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`). It has no runtime dependencies of its own.

## OpenCode (used, not shipped)

ghost runs the unmodified OpenCode 2 program (https://github.com/anomalyco/opencode, MIT licence) through
its documented plugin API. Nothing of OpenCode is in this repository or in ghost's npm package: `ghost host
pin` fetches the platform build named in `contract/hosts.json` from the npm registry into ghost's own data
folder, with install scripts off, and npm checks the registry's integrity hash.

## oh-my-openagent (ideas only)

Some behaviours of the OpenCode layer (`opencode-layer/`) follow ideas from oh-my-openagent by Yeongyu Kim,
which is under the Sustainable Use License. The layer was written from our own specification
(`opencode-layer/SPEC.md`), which describes observable effects in our own words. It contains none of that
project's code, prompts or names.
