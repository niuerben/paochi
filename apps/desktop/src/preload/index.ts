import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('paochi', {
  saveFile: (text: string, name: string) => ipcRenderer.invoke('paochi:save', text, name),
  selectFile: () => ipcRenderer.invoke('paochi:select'),
  openUrl: (url: string) => ipcRenderer.invoke('paochi:open', url),
  notify: (title: string, body: string, subjectId: string) =>
    ipcRenderer.invoke('paochi:notify', title, body, subjectId),
  onNotification: (callback: (id: string) => void) => {
    const listener = (_event: unknown, id: string) => callback(id);
    ipcRenderer.on('paochi:notification-click', listener);
    return () => ipcRenderer.removeListener('paochi:notification-click', listener);
  },
});
