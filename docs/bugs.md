# Known bugs and unchecked facts

Open ones only: delete an entry when it is fixed or checked. The code is the proof, so check that a bug is still there before fixing it.

## Not tested

- **Wealth Atlas reading the unit price**, on the phone and from the published site, where the browser may first ask for permission to reach this computer.
  The phone can't reach the Mac's address, so the script fails there. By Wealth Atlas's code (`AssetService.ts`, `ScriptExecutor.ts`, read on 29 December 2026)
  a failed script leaves the stored value alone and is not tried again for an hour, so the value should arrive by sync.
