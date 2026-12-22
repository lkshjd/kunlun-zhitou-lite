const fs = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');

const locked = new Set(['EPERM', 'EBUSY', 'EACCES']);
const retryDelays = [100, 200, 400, 800, 1500, 2000];

// Both directories are owned by this export. A complete staging folder must
// survive a publish failure, so cleanup only follows a successful copy.
async function publishExport(staging, destination, signal, { io = fs, wait = delay } = {}) {
  try {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        await io.rename(staging, destination);
        return;
      } catch (error) {
        if (!locked.has(error.code)) throw error;
        if (attempt === retryDelays.length) break;
        await wait(retryDelays[attempt], undefined, { signal });
      }
    }
    signal?.throwIfAborted();
    await io.cp(staging, destination, { recursive: true, force: false, errorOnExist: true });
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`成品发布失败，已生成的文件保留在：${staging}`, { cause: error });
  }
  void io.rm(staging, { recursive: true, force: true }).catch(() => {});
}

module.exports = { publishExport };
