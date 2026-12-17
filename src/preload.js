const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ez', {
  // chama uma função do main e devolve o resultado (ou joga o erro)
  call: async (method, ...args) => {
    const r = await ipcRenderer.invoke('ez', method, args);
    if (!r.ok) {
      const err = new Error(r.error);
      err.detail = r.detail;
      throw err;
    }
    return r.data;
  },
  on: (channel, fn) => {
    if (['state', 'log', 'progress'].includes(channel)) ipcRenderer.on(channel, (_e, d) => fn(d));
  }
});
