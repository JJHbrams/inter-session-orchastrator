export const APPROVAL_HEADER = 'X-Rooms-Approval-Token';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const roomDetails = new RegExp(`^/api/rooms/${uuid}$`, 'i');
const orcaSettings = new RegExp(`^/api/rooms/${uuid}/sessions/${uuid}/orca-permission$`, 'i');
const roomApprovalAction = new RegExp(`^/api/rooms/${uuid}/(?:permissions/${uuid}|tool-approval|sessions/${uuid}/tool-approval|sessions/create|join)$`, 'i');
const consultationGrant = new RegExp(`^/api/consultation-grants(?:/${uuid}/revoke)?$`, 'i');
const nativeInvite = /^\/api\/sessions\/(?:codex-direct|claude-direct|native-chat)$/;

function isApprovalRoute(details, origin) {
  let url;
  try { url = new URL(details.url); } catch { return false; }
  if (url.origin !== origin || url.search || url.hash) return false;
  if (details.method === 'GET') return roomDetails.test(url.pathname) || orcaSettings.test(url.pathname);
  return details.method === 'POST' && (roomApprovalAction.test(url.pathname) || consultationGrant.test(url.pathname) || nativeInvite.test(url.pathname) || orcaSettings.test(url.pathname));
}

export function trustedApprovalRequest(details, { activeWindow, origin, approvalToken }) {
  const contents = activeWindow?.webContents, frame = details?.frame;
  if (!contents || !approvalToken || details?.webContentsId !== contents.id || frame !== contents.mainFrame) return false;
  try {
    if (new URL(contents.getURL()).origin !== origin || new URL(frame.url).origin !== origin) return false;
  } catch { return false; }
  return isApprovalRoute(details, origin) ? approvalToken : false;
}

export function installApprovalHeader(session, getTrustedRequest) {
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    const trusted = getTrustedRequest(details);
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders).filter(([name]) => name.toLowerCase() !== APPROVAL_HEADER.toLowerCase()));
    if (!trusted) return callback({ requestHeaders });
    callback({ requestHeaders: { ...requestHeaders, [APPROVAL_HEADER]: trusted } });
  });
}
