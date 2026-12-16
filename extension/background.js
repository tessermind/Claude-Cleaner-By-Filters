// Клик по иконке: на claude.ai открыть/закрыть панель, в других вкладках — открыть claude.ai.
chrome.action.onClicked.addListener(async (tab) => {
  if (tab.url && tab.url.startsWith('https://claude.ai/')) {
    try {
      await chrome.tabs.sendMessage(tab.id, 'cc-toggle');
    } catch {
      // вкладка открыта до установки расширения — content script в ней ещё нет
      await chrome.tabs.reload(tab.id);
    }
  } else {
    chrome.tabs.create({ url: 'https://claude.ai/recents' });
  }
});
