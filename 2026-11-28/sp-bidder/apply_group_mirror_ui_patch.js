'use strict';
/**
 * Adds a "GoComet group copy" card to the console's Notification page (dashboard/dist bundle).
 * The console SOURCE (dashboard/src) is not in the repo snapshot, so - like apply-email-login-patch.js -
 * this patches the built bundle that dashboard/dist/index.html loads. Idempotent; keeps a backup.
 *
 *   node apply_group_mirror_ui_patch.js [projectRoot]
 *
 * The card edits config.groupMirror through the existing POST /api/config (live, no restart):
 *   - master switch, target-price switch, bulk-inquiry switch
 *   - "bulk = more than N vehicles"  (default 5)
 *   - the WhatsApp group id          (default 120363432548721659@g.us)
 *
 * If you rebuild the console from source later, port this card into the Notifications page there.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(process.argv[2] || __dirname);
const distDir = path.join(root, 'dashboard', 'dist');
const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
const m = html.match(/\/assets\/(index-[A-Za-z0-9_-]+\.js)"/);
if (!m) { console.error('cannot find the bundle in dashboard/dist/index.html'); process.exit(1); }
const file = path.join(distDir, 'assets', m[1]);
let s = fs.readFileSync(file, 'utf8');
if (s.includes('grpMirrorCfg')) { console.log('already patched:', m[1]); process.exit(0); }

function once(find, replace) {
  const n = s.split(find).length - 1;
  if (n !== 1) { console.error(`anchor matched ${n} times (need exactly 1): ${find.slice(0, 70)}...`); process.exit(1); }
  s = s.replace(find, () => replace);
}

// 1. state (inside the Notifications component)
once('[b,g]=y.useState({}),v=()=>nD()',
  '[b,g]=y.useState({}),[grpMirrorCfg,setGrpMirrorCfg]=y.useState({enabled:!0,groupJid:"120363432548721659@g.us",targetPrice:!0,bulkInquiry:!0,bulkAboveVehicles:5}),[grpMirrorVehicles,setGrpMirrorVehicles]=y.useState("5"),[grpMirrorJid,setGrpMirrorJid]=y.useState("120363432548721659@g.us"),v=()=>nD()');

// 2. load from /api/config
once('r(E.config.gocometNotifyMode||"dashboard"),o(',
  'r(E.config.gocometNotifyMode||"dashboard"),(E.config.groupMirror&&(setGrpMirrorCfg(E.config.groupMirror),setGrpMirrorVehicles(String(E.config.groupMirror.bulkAboveVehicles)),setGrpMirrorJid(E.config.groupMirror.groupJid))),o(');

// 3. save handler (partial save, optimistic, rolled back on error)
once('v()};return u?a.jsx(se,{children:a.jsxs(ie,{className:"p-10',
  'v()};const grpMirrorSave=async E=>{const M=grpMirrorCfg;setGrpMirrorCfg({...M,...E}),f(!0),m("");const L=await Uu({groupMirror:E});f(!1),L.error?(m(L.error),setGrpMirrorCfg(M),setGrpMirrorVehicles(String(M.bulkAboveVehicles)),setGrpMirrorJid(M.groupJid)):L.config&&L.config.groupMirror&&(setGrpMirrorCfg(L.config.groupMirror),setGrpMirrorVehicles(String(L.config.groupMirror.bulkAboveVehicles)),setGrpMirrorJid(L.config.groupMirror.groupJid))};return u?a.jsx(se,{children:a.jsxs(ie,{className:"p-10');

// 4. the card, placed right under the Channel card
const card = 'a.jsxs(se,{children:[a.jsx(Re,{children:a.jsxs(Ee,{className:"flex items-center gap-2 text-sm",children:["GoComet group copy",a.jsx(Wu,{text:"An EXTRA copy of two GoComet messages goes to one WhatsApp group: customer target-price requests (with what the customer wants, what we quoted and the market rate entered) and bulk inquiries. The normal alerts to the team are not changed."})]})}),a.jsxs(ie,{className:"space-y-3 pt-0",children:['
  + 'a.jsxs("div",{className:"flex items-center justify-between gap-3",children:[a.jsx("span",{className:"text-sm font-medium",children:"Send copy to the group"}),a.jsx(Yt,{checked:!!grpMirrorCfg.enabled,onCheckedChange:E=>grpMirrorSave({enabled:E}),"aria-label":"Toggle GoComet group copy",disabled:d})]}),'
  + 'a.jsxs("div",{className:"flex items-center justify-between gap-3 border-t pt-3",children:[a.jsx("span",{className:"text-sm",children:"Target price"}),a.jsx(Yt,{checked:!!grpMirrorCfg.targetPrice,onCheckedChange:E=>grpMirrorSave({targetPrice:E}),"aria-label":"Toggle target price copy",disabled:d||!grpMirrorCfg.enabled})]}),'
  + 'a.jsxs("div",{className:"flex items-center justify-between gap-3",children:[a.jsx("span",{className:"text-sm",children:"Bulk inquiry"}),a.jsx(Yt,{checked:!!grpMirrorCfg.bulkInquiry,onCheckedChange:E=>grpMirrorSave({bulkInquiry:E}),"aria-label":"Toggle bulk inquiry copy",disabled:d||!grpMirrorCfg.enabled})]}),'
  + 'a.jsxs("div",{className:"border-t pt-3",children:[a.jsx("span",{className:"text-xs font-medium text-muted-foreground",children:"Bulk inquiry = more than this many vehicles"}),a.jsxs("div",{className:"mt-1.5 flex items-center gap-2",children:[a.jsx(he,{value:grpMirrorVehicles,onChange:E=>setGrpMirrorVehicles(E.target.value.replace(/\\D/g,"").slice(0,3)),inputMode:"numeric",maxLength:3,className:"w-24"}),a.jsx(ee,{variant:"outline",size:"sm",disabled:d||!(parseInt(grpMirrorVehicles,10)>=1)||parseInt(grpMirrorVehicles,10)===grpMirrorCfg.bulkAboveVehicles,onClick:()=>grpMirrorSave({bulkAboveVehicles:parseInt(grpMirrorVehicles,10)}),children:"Save"})]}),a.jsx("p",{className:"mt-1.5 text-xs text-muted-foreground",children:"Currently: loads needing more than "+grpMirrorCfg.bulkAboveVehicles+" vehicles."})]}),'
  + 'a.jsxs("div",{className:"border-t pt-3",children:[a.jsx("span",{className:"text-xs font-medium text-muted-foreground",children:"WhatsApp group id"}),a.jsxs("div",{className:"mt-1.5 flex items-center gap-2",children:[a.jsx(he,{value:grpMirrorJid,onChange:E=>setGrpMirrorJid(E.target.value.trim()),placeholder:"120363...@g.us",className:"w-full"}),a.jsx(ee,{variant:"outline",size:"sm",disabled:d||!/^\\d+(-\\d+)?@g\\.us$/.test(grpMirrorJid)||grpMirrorJid===grpMirrorCfg.groupJid,onClick:()=>grpMirrorSave({groupJid:grpMirrorJid}),children:"Save"})]})]})'
  + ']})]}),';
once('a.jsxs(se,{children:[a.jsx(Re,{children:a.jsx(Ee,{className:"text-sm",children:"Who gets alerts"})})', card + 'a.jsxs(se,{children:[a.jsx(Re,{children:a.jsx(Ee,{className:"text-sm",children:"Who gets alerts"})})');

fs.copyFileSync(file, file + '.bak-before-group-mirror');
fs.writeFileSync(file, s);
console.log('patched', m[1], '(backup: .bak-before-group-mirror)');
