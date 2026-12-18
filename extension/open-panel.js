const panelUrl = chrome.runtime.getURL("panel.html");
const panelWindowKey = "exportPanelWindow";
let opening = Promise.resolve();

chrome.action.onClicked.addListener((tab) => {
  opening = opening.then(() => showPanel(tab)).catch((error) => {
    console.error("Unable to open LinkedIn export panel", error);
  });
});

async function showPanel(tab) {
  const stored = (await chrome.storage.session.get(panelWindowKey))[panelWindowKey];
  const contexts = await chrome.runtime.getContexts({contextTypes: ["TAB", "POPUP"]});
  const visiblePanels = contexts.filter(({documentUrl, windowId}) => windowId >= 0
    && documentUrl?.split("?")[0] === panelUrl);
  const candidates = new Set([...visiblePanels.map(({windowId}) => windowId), stored]);
  for (const id of candidates) {
    if (id == null) continue;
    try {
      const window = await chrome.windows.get(id);
      if (window.state === "minimized") await chrome.windows.update(id, {state: "normal"});
      await chrome.windows.update(id, {focused: true});
      if (id !== stored) await chrome.storage.session.set({[panelWindowKey]: id});
      return;
    } catch (error) {
      // A popup can close between enumerating and focusing it.
      if (await chrome.windows.get(id).catch(() => null)) throw error;
    }
  }
  const panel = new URL(panelUrl);
  if (tab.id != null) panel.searchParams.set("tab", tab.id);
  const created = await chrome.windows.create({url: panel.href, type: "popup", width: 560, height: 680});
  await chrome.storage.session.set({[panelWindowKey]: created.id});
}
