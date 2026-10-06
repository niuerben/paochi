declare global {
  interface Window {
    paochi?: {
      saveFile: (text: string, suggestedName: string) => Promise<string | null>;
      selectFile: () => Promise<{ name: string; text: string } | null>;
      openUrl: (url: string) => Promise<void>;
      notify: (title: string, body: string, subjectId: string) => Promise<boolean>;
      onNotification: (callback: (subjectId: string) => void) => () => void;
    };
  }
}
export async function saveText(text: string, name: string) {
  if (window.paochi) return window.paochi.saveFile(text, name);
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return name;
}
export async function openUrl(url: string) {
  if (window.paochi) return window.paochi.openUrl(url);
  window.open(url, '_blank', 'noopener,noreferrer');
}
