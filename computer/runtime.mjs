import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {Engine} from './engine.mjs';
import {PUMP_TOKEN,QUOTES} from './solscan.mjs';
import {createStudy,summaryText} from './study.mjs';
import {buildAnalytics,digestMessages} from './analytics.mjs';
import {createThinkingBrain,createBackup,restoreIfEmpty,mirrorTotals} from './brain.mjs';
import {createGitSync,createVault} from './vault.mjs';
import {createDuel} from './duel.mjs';
import {createPumpApi} from './pumpapi.mjs';
import {createPumpProfile,parseProfile} from './pumpprofile.mjs';
import {voiceConfig,voiceStatus,createVoiceCaller,voiceXml} from './voicecall.mjs';
import {createUltron,cleanSettings,hookKey,bigWinDue,providerFields,maskPhones,ULTRON_VOICES,STYLES,styleOf} from './ultron.mjs';
import {createMemory} from './memory.mjs';
import {createCallLog} from './calllog.mjs';
import {morningDue,morningBrief} from './morning.mjs';
import {tradeRows} from './dashcalc.mjs';
import {createGoal} from './goal.mjs';
import {buyContextFromLogs,tokensOut,buildBuyTransaction,readGlobal,pickFeeRecipient,pickBuybackRecipient,startBlockhashCache,createSellDesk,decodeBondingCurve,quotedInSol,PUMP,TOKEN,TOKEN_2022} from './pumpbuild.mjs';

const val = (key, fallback) => process.env[key]?.trim() || fallback;
const number = (key, fallback) => Number(val(key,String(fallback)));
export function runtimeConfig(c, demo=false) {
  const out = {mode:demo?'demo':c.dryRun?'paper':'live', timezone:c.timezone,
    sizing:val('SIZING_MODE','fixed'), multiplier:number('COPY_MULTIPLIER',1),
    buySol:c.buySol, buyUsd:number('BUY_USD',0), maxBuy:number('MAX_BUY_SOL',number('BUY_USD',0)>0?Math.max(c.buySol,1):c.buySol), minBuy:number('MIN_BUY_SOL',0.005),
    reserve:c.minSolReserve, feeBudget:(['max','market'].includes(val('FEE_MODE','max'))?number('TIP_MAX_SOL',0.002)+number('PRIORITY_FEE_MAX_SOL',0.001):c.tipSol+c.priorityFeeSol)+0.005,
    slippage:c.slippagePct, dailyCap:c.dailyCapSol>0?c.dailyCapSol:0, minLeaderUsd:c.minLeaderBuyUsd,
    maxAge:c.maxSignalAgeSec, maxSellAge:number('MAX_SELL_SIGNAL_AGE_SEC',300), pumpOnly:c.pumpOnly,
    oneBuy:c.oneBuyPerMint, autoSell:val('AUTO_SELL',demo?'true':'false')==='true', autoCopy:val('AUTO_COPY','true') === 'true', paperBalance:number('PAPER_BALANCE_SOL',1.65), dailyLossLimit:number('DAILY_LOSS_LIMIT_SOL',0),
    maxPositions:number('MAX_OPEN_POSITIONS',2), dailyCapUsd:number('DAILY_CAP_USD',600)};
  for (const k of ['multiplier','buySol','maxBuy','minBuy','reserve','feeBudget','slippage','dailyCap','minLeaderUsd','maxAge','maxSellAge','paperBalance','maxPositions','dailyCapUsd'])
    if (!Number.isFinite(out[k]) || out[k]<0) throw new Error('invalid setting '+k);
  // PAPER: the pretend balance never stops a study (on 2026-10-11 a 1 SOL cap stopped it after 10
  // trades and 14 Decu buys were never studied). PAPER_UNLIMITED=false restores the paper limits.
  if (out.dailyCap===0) out.dailyCap=Infinity; // DAILY_CAP_SOL=0 (default): no daily spending cap
  if (!['fixed','proportional'].includes(out.sizing) || out.minBuy<=0 || out.minBuy>out.maxBuy || out.maxBuy>out.dailyCap || out.multiplier>1) throw new Error('invalid sizing bounds (multiplier must be 0–1)');
  out.paperUnlimited = out.mode==='paper' && val('PAPER_UNLIMITED','true')==='true';
  return out;
}

export function normalize(tx, leader, detectBuy, detectSell) {
  if (!tx?.meta || tx.meta.err) return [];
  const keys = tx.transaction.message.accountKeys;
  const index = keys.findIndex(k=>(typeof k==='string'?k:k.pubkey)===leader);
  if (index<0) return [];
  const pre = new Map(), post = new Map(), decimals = new Map();
  for (const [rows,map] of [[tx.meta.preTokenBalances,pre],[tx.meta.postTokenBalances,post]]) {
    for (const b of rows || []) if(b.owner===leader) {
      map.set(b.mint,(map.get(b.mint)||0n)+BigInt(b.uiTokenAmount.amount)); decimals.set(b.mint,b.uiTokenAmount.decimals);
    }
  }
  const common = {sig:tx.transaction.signatures[0],time:tx.blockTime || Date.now()/1000,leaderBalanceSol:tx.meta.preBalances[index]/1e9};
  const buy = detectBuy(tx,leader), sell = detectSell(tx,leader), result=[];
  // A transaction may both buy and sell. Preserve both sides instead of buy || sell.
  if (sell) for(const x of sell.sold) result.push({...common,side:'sell',mint:x.mint,sol:sell.sold.length===1?sell.receivedSol:null,soldRaw:((pre.get(x.mint)||0n)-(post.get(x.mint)||0n)).toString(),beforeRaw:(pre.get(x.mint)||0n).toString(),decimals:decimals.get(x.mint)});
  if (buy) {
    // Multi-mint trade allocation cannot be inferred from aggregate SOL spend.
    if (buy.bought.length===1 && buy.spentStableUsd===0) result.push({...common,side:'buy',mint:buy.bought[0].mint,sol:buy.spentSol,raw:((post.get(buy.bought[0].mint)||0n)-(pre.get(buy.bought[0].mint)||0n)).toString(),pump:buy.pump,decimals:decimals.get(buy.bought[0].mint)});
  }
  return result;
}

/**
 * Why a leader transaction produced no copy signal, when it is still a trade worth knowing about:
 * he paid with PUMP tokens he already held (the bot buys with SOL only), or a memecoin↔memecoin
 * swap. Returns {kind, mint} or null.
 */
export function classifyUnsupported(tx, leader) {
  if (!tx?.meta || tx.meta.err) return null;
  const keys = tx.transaction?.message?.accountKeys || [];
  const k = keys.find(x => (typeof x === 'string' ? x : x.pubkey) === leader);
  if (!k || (typeof k === 'object' && !k.signer)) return null;
  const delta = new Map();
  for (const [rows, sign] of [[tx.meta.preTokenBalances, -1n], [tx.meta.postTokenBalances, 1n]])
    for (const b of rows || []) if (b.owner === leader) delta.set(b.mint, (delta.get(b.mint) || 0n) + sign * BigInt(b.uiTokenAmount.amount));
  const coins = [...delta].filter(([m, d]) => !QUOTES.has(m) && d !== 0n);
  const pump = delta.get(PUMP_TOKEN) || 0n;
  if (pump < 0n && coins.length === 1 && coins[0][1] > 0n) return {kind: 'paid-with-pump', mint: coins[0][0]};
  if (pump > 0n && coins.length === 1 && coins[0][1] < 0n) return {kind: 'sold-for-pump', mint: coins[0][0]};
  if (coins.length === 2 && coins.some(([, d]) => d > 0n) && coins.some(([, d]) => d < 0n)) return {kind: 'token-swap', mint: coins.find(([, d]) => d > 0n)[0]};
  return null;
}

/** Phone alert (ntfy) for an engine event, or null. Paper/demo alerts are labelled so they can't be mistaken for real trades. */
export function alertFor(e, mode, leaderLabel='Decu') {
  const tag = mode==='live' ? '' : mode==='paper' ? '[PAPER] ' : '[DEMO] ';
  const short = m => (m||'').slice(0,6)+'…';
  const pump = m => 'https://pump.fun/coin/'+m, tx = s => 'https://solscan.io/tx/'+s;
  if (e.type==='leader-sold') return {title:`${tag}${leaderLabel} SOLD a coin you hold`, body:`He is selling ${short(e.mint)}. The bot will NOT sell (manual-sell style).\nSell by hand in Phantom if you want out.\nToken: ${e.mint}`, priority:5, tags:['rotating_light'], click:pump(e.mint)};
  if (e.type==='confirmed' && e.side==='buy') return {title:`${tag}Copied ${leaderLabel}: bought ${short(e.mint)}`, body:`Spent ${(-e.solDelta).toFixed(4)} SOL incl. fees\nToken: ${e.mint}`, priority:mode==='live'?5:3, tags:['white_check_mark'], click:mode==='live'?tx(e.signature):pump(e.mint)};
  const RULE={stoploss:'stop-loss','gain-target':'+15% gate','hold-limit':'10 min limit','no-price':'no price','sell-all':'sell everything','retry-sell':'retry','manual-sell':'sold from the dashboard'};
  const pc=x=>x==null||!Number.isFinite(x)?'?':`${x>=0?'+':''}${(x*100).toFixed(1)}%`;
  if (e.type==='confirmed' && e.side==='sell') {
    const how=e.rule?` (${RULE[e.rule]||e.rule})`:'';
    const fill=e.closed&&e.trigger!=null&&e.pnl!=null?`\nTriggered at ${pc(e.trigger)} · closed at ${pc(e.pnl)} (${Math.abs((e.pnl-e.trigger)*100).toFixed(1)} points ${e.pnl<e.trigger?'worse':'better'} than the trigger)`:'';
    return {title:`${tag}${e.closed?'POSITION CLOSED':'Sold part of'} ${short(e.mint)}${e.closed&&e.pnl!=null?` ${pc(e.pnl)}`:''}${how}`, body:`Received ${Number(e.solDelta).toFixed(4)} SOL after fees${fill}\nToken: ${e.mint}`, priority:4, tags:['moneybag'], click:mode==='live'?tx(e.signature):pump(e.mint)};
  }
  if (e.type==='submitted' && e.side==='sell' && mode==='live') return {title:`${tag}SELL SENT ${short(e.mint)}${e.rule?` (${RULE[e.rule]||e.rule})`:''}`, body:`Sell transaction sent; waiting for it to land.\nTx: ${e.signature}`, priority:3, tags:['outbox_tray'], click:tx(e.signature)};
  if (e.type==='price-check-failing') return {title:`${tag}Price checks failing: ${short(e.mint)}`, body:`${e.fails} price checks in a row failed (last known ${pc(e.last)}). The stop-loss cannot see the price. ${'The bot sells anyway if it keeps failing.'}\nToken: ${e.mint}`, priority:4, tags:['warning'], click:pump(e.mint)};
  if (e.type==='unsellable') return {title:`${tag}CAN'T SELL ${short(e.mint)}`, body:`${e.attempts} sell attempts failed: ${String(e.message||'').slice(0,200)}\n${mode==='paper'?'Paper: no price to sell at yet; the bot keeps trying. No real money involved.':'The bot keeps trying. Check the coin; you may need to sell by hand in Phantom.'}\nToken: ${e.mint}`, priority:5, tags:['rotating_light'], click:pump(e.mint)};
  if (e.type==='breaker') return {title:`${tag}New buys paused (circuit breaker)`, body:e.message, priority:4, tags:['no_entry']};
  if (e.type==='power-off') return {title:`${tag}Bot OFF: no Helius or Solscan use`, body:`Not watching ${leaderLabel} and not using any data credits${e.open?` (${e.open} position(s) still open: no stop-loss while off)`:''}.\nTurn it back ON from the dashboard.${e.by&&e.by!=='dashboard'?`\n(${e.by})`:''}`, priority:3, tags:['zzz']};
  if (e.type==='power-on') return {title:`${tag}Bot ON: watching ${leaderLabel} again`, body:'Helius and Solscan are in use again.', priority:3, tags:['white_check_mark']};
  // PAPER: a sell retried for want of a price is logged only (CAN'T SELL says it once); live failures always alert
  if (e.type==='failed' && mode==='paper' && e.side==='sell' && /no paper sell quote/.test(e.message||'')) return null;
  if (e.type==='failed') return {title:`${tag}Trade FAILED (${e.side})`, body:`${e.message||'unknown error'}\nToken: ${e.mint}\nNo tokens changed hands.`, priority:4, tags:['x'], click:pump(e.mint)};
  if (e.type==='unresolved') return {title:`${tag}Trade outcome UNKNOWN`, body:`${e.message||''}\nThe bot keeps checking and will not double-trade.\nTx: ${e.signature||'?'}`, priority:5, tags:['warning'], click:e.signature?tx(e.signature):undefined};
  if (e.type==='unsupported' && e.kind==='paid-with-pump') return {title:`${tag}${leaderLabel} bought with PUMP tokens (not copied)`, body:`He paid with PUMP tokens he held, not SOL. This bot buys with SOL only, so it skipped this one.\nToken: ${e.mint}`, priority:2, tags:['eyes'], click:pump(e.mint)};
  if (e.type==='exit-rule') {
    const p=e.pnl==null?'':` (${e.pnl>=0?'+':''}${(e.pnl*100).toFixed(1)}% incl. fees)`;
    const t={stoploss:[`STOP TRIGGERED: selling ${short(e.mint)}${p}`,`The coin fell ${e.move!=null?(e.move*100).toFixed(0)+'%':'20%+'} from the bot's entry price: selling everything now.`,4,'stop_sign'],'gain-target':[`+15% reached: selling ${short(e.mint)}${p}`,`It reached +15% within 15 s of ${leaderLabel}'s buy: selling now.`,3,'moneybag'],'hold-until-his-sell':[`Holding ${short(e.mint)} until ${leaderLabel} sells${p}`,`Never reached +15% within 15 s of ${leaderLabel}'s buy, so the bot waits for his sell (stop-loss still on).`,2,'hourglass'],'hold-limit':[`Time limit: selling ${short(e.mint)}${p}`,'Held 10 minutes without his sell: selling everything.',3,'alarm_clock'],'sell-all':[`Selling ${short(e.mint)} (sell everything)`,'The sell-everything button was pressed on the dashboard.',4,'rotating_light'],'manual-sell':[`Selling ${short(e.mint)} (you pressed Sell)${p}`,'The Sell button for this coin was pressed on the dashboard: selling all of it now.',4,'outbox_tray'],'no-price':[`NO PRICE: selling ${short(e.mint)}`,'The price could not be checked several times in a row, so the bot is selling to be safe.',4,'warning']}[e.rule];
    if (t) return {title:`${tag}${t[0]}`, body:`${t[1]}\nToken: ${e.mint}`, priority:t[2], tags:[t[3]], click:pump(e.mint)};
  }
  if (e.type==='provider-gap' && false) return {title:`${tag}Helius missed a ${leaderLabel} trade`, body:`Solscan caught it and the bot processed it late.\nTx: ${e.leaderSignature}`, priority:3, tags:['satellite'], click:tx(e.leaderSignature)};
  if (e.type==='emergency-stop') return {title:`${tag}EMERGENCY STOP`, body:`${e.message}\nTurn a trading style back ON in the dashboard to resume.`, priority:5, tags:['rotating_light']};
  if (e.type==='alerts-on') return {title:`${tag}Alerts ON`, body:'Phone alerts resumed.', priority:2, tags:['bell']};
  if (e.type==='paused' || e.type==='resumed') return {title:`${tag}Bot ${e.type==='paused'?'PAUSED (no new buys)':'RESUMED'}`, body:'Changed from the dashboard.', priority:3, tags:['pause_button']};
  if (e.type==='started') return {title:`${tag}Copy bot started (${mode.toUpperCase()})`, body:e.note||'', priority:2, tags:['robot']};
  return null;
}

/** Paper results per exit timing. stats = engine.d.paperStats: {mint:{cost, exits:{'buy+4s':sol,...}}}. */
export function paperSummary(stats={}) {
  const by={};
  for (const t of Object.values(stats)) for (const [k,v] of Object.entries(t.exits||{})) {
    if (v==null) continue; const r=(by[k] ||= {exit:k,trades:0,wins:0,pnlSol:0}); const p=v-t.cost; r.trades++; r.pnlSol+=p; if(p>0) r.wins++;
  }
  return Object.values(by).sort((a,b)=>a.exit.localeCompare(b.exit));
}

export async function startRuntime(k, {demo=false}={}) {
  const c = runtimeConfig(k.config,demo), status={websocket:'starting',lastPoll:null,lastSignal:null,errors:0,firstSeen:{ws:0,poll:0,solscan:0,pumpportal:0},gaps:0,unsupported:0,otherWallets:0};
  c.wallet=c.mode==='live'?k.kp.publicKey:null;
  // ENTRY-PREMIUM FILTER: skip a buy priced more than MAX_PAY_ABOVE_DECU_PCT (default 30) above Decu's
  // own price. FAIL-CLOSED: with no Decu price or no current price the bot does not buy. PAPER uses the
  // same filter (PAPER_MAX_PAY_PCT, default = the live value) so paper behaves like live; every buy it
  // skips is still studied (SKIPPED alerts), so the research keeps all of Decu's trades.
  const filterPct = number('MAX_PAY_ABOVE_DECU_PCT',15);
  // Extra filters only REPORTED (alerts, reports): "10%" and "25%". Skipped buys within the widest one are alerted.
  const reportPcts = String(val('FILTER_REPORT_PCTS','10,25')).split(',').map(Number).filter(x=>x>0);
  // FEES: current priority fee + tip (FEE_MODE=max: top of the market, refreshed in the background).
  const fee = () => k.fees ? k.fees() : {priorityFeeSol:k.config.priorityFeeSol, tipSol:k.config.tipSol};
  const sideFee = () => { const f=fee(); return f.priorityFeeSol+f.tipSol+0.000005; };
  // PRICE vs PRICE: the price per token that went into the curve, fees excluded, the same basis as
  // Decu's own trade event (his sol_amount is net of the pool fee). Fees are reported separately.
  const poolFee = (k.config.pumpFeePct ?? 1.25)/100;
  const netPrice = (solIn, raw, feeFrac=poolFee) => raw>0 ? solIn*(1-feeFrac)/raw : null;
  const solUsd = () => k.solUsdNow ? k.solUsdNow() : null;
  const maxPayPct = demo ? 0 : c.mode==='live' ? filterPct : number('PAPER_MAX_PAY_PCT',filterPct);
  // THE RULES the bot trades by. In PAPER the brain (brain.mjs) may tune them inside fixed limits; LIVE never
  // changes them on its own (the brain only suggests). defaults = the settings, what a revert goes back to.
  const rules={maxPayPct,stopLossPct:number('STOP_LOSS_PCT',20),gainGatePct:number('GAIN_GATE_PCT',15)}, ruleDefaults={...rules};
  let thinking=null;
  const sellSlippagePct=number('SELL_SLIPPAGE_PCT',35), fastSells=val('FAST_PATH_SELLS','false')==='true';
  // CIRCUIT BREAKERS (new buys only; sells always run): BUY_FAIL_BREAKER (3) failed buys in a row ->
  // no new buys for BUY_FAIL_COOLDOWN_MIN (10); Helius websocket down for STALE_DATA_SEC (30) -> no
  // new buys until it is back (late signals mean a high entry premium).
  const breakerFails=number('BUY_FAIL_BREAKER',3), cooldownMs=number('BUY_FAIL_COOLDOWN_MIN',10)*60_000, staleMs=number('STALE_DATA_SEC',30)*1000;
  let ultronBigWin=null; // set once the Ultron agent exists: rings the owner on a big win
  let failedBuysInRow=0, buyCooldownUntil=0, gateWsDownSince=null, exits=null, onSellFailed=null, exitSeq=0, stopped=false;
  c.gate=()=>{
    if(Date.now()<buyCooldownUntil) return `circuit breaker: ${breakerFails} buys failed in a row, new buys resume in ${Math.ceil((buyCooldownUntil-Date.now())/60000)} min`;
    if(demo || staleMs<=0) return null;
    if(status.websocket!=="subscribed") { gateWsDownSince??=Date.now(); if(Date.now()-gateWsDownSince>staleMs) return "market data stale: Helius websocket down"; }
    else gateWsDownSince=null;
    return null;
  };
  // Keep the journal from filling the disk: over 50 MB it moves to trades.log.1 at startup.
  try { if (fs.statSync(k.config.logFile).size > 50e6) fs.renameSync(k.config.logFile, k.config.logFile+'.1'); } catch {}
  const token = val('DASHBOARD_TOKEN','');
  if (!demo && !k.config.dryRun && token.length<24) throw new Error('LIVE requires DASHBOARD_TOKEN of at least 24 characters');
  const secrets = [token,k.config.privateKey,k.config.heliusKey,k.config.solscanKey,k.config.jupiterApiKey,k.config.pumpPortalKey,val('GITHUB_VAULT_TOKEN',''),val('GITHUB_BACKUP_TOKEN',''),val('PUMP_API_KEY',''),val('TWILIO_API_SECRET',''),val('TWILIO_AUTH_TOKEN',''),val('SIGNALWIRE_API_TOKEN',''),val('SIGNALWIRE_API_KEY_2',''),val('ANTHROPIC_API_KEY','')].filter(Boolean);
  const clean = v => { let s=JSON.stringify(v); for(const secret of secrets) s=s.split(secret).join('[REDACTED]'); return JSON.parse(k.redact(s)); };
  const log = e => {
    // Sell outcomes: was the position closed, and how did the fill compare with the exit trigger?
    if (e.type==='confirmed' && e.side==='sell' && engine) { const p=engine.d.positions[e.mint], x=exits?.get(e.mint); if(p) { e.closed=BigInt(p.raw||'0')===0n; if(e.closed && p.costSol>0) e.pnl=(p.realizedSol-p.costSol)/p.costSol; } if(x) { e.rule=x.rule; e.trigger=x.trigger; } if(e.closed) exits?.delete(e.mint); }
    if (e.type==='submitted' && e.side==='sell' && exits?.has(e.mint)) e.rule=exits.get(e.mint).rule;
    if (e.type==='failed' && e.side==='sell' && engine) setTimeout(()=>{ if(!stopped) onSellFailed?.(e.mint,e.message); },0).unref?.();
    if (e.type==='confirmed' && e.side==='buy') {
      failedBuysInRow=0;
      // the sell is armed now (if the local buy did not already) and the coin's details are saved with the
      // position, so a restart re-arms it without a lookup
      const kit=armSell(e.mint), p=engine?.d.positions[e.mint];
      if(p && kit) { if(kit.tokenProgram) p.tokenProgram??=kit.tokenProgram; if(kit.creator) p.creator??=kit.creator; }
    }
    if (e.type==='confirmed' && e.side==='sell' && e.closed) desk?.disarm(e.mint);
    // CLOSED-TRADE LEDGER (analytics): the realized result of every position the bot closed
    if (e.type==='confirmed' && e.side==='sell' && e.closed && engine) { const p=engine.d.positions[e.mint]; if(p && p.costSol>0) { const L=(engine.d.closedTrades ||= []);
      L.push({mint:e.mint,symbol:study?.records?.findLast?.(r=>r.mint===e.mint)?.symbol||null,boughtAt:p.boughtAt||null,closedAt:Date.now(),costSol:p.costSol,pnlSol:Math.round((p.realizedSol-p.costSol)*1e6)/1e6,pnlPct:e.pnl??null,rule:e.rule||'his sell / other'}); if(L.length>2000) L.splice(0,L.length-2000); goal?.add(c.mode,L.at(-1),solUsd(),{soon:true}); ultronBigWin?.(L.at(-1)); } }
    // a failed sell may have used a wrong pushed balance: the retry reads the chain. A failed buy leaves
    // nothing to sell: its armed sell (and its token-account watch) goes too.
    if (e.type==='failed' && e.side==='sell') desk?.forgetBalance(e.mint);
    if (e.type==='failed' && e.side==='buy' && desk && engine && !(BigInt(engine.d.positions[e.mint]?.raw||'0')>0n)) desk.disarm(e.mint);
    if (e.type==='failed' && e.side==='buy' && !/entry premium|Decu price|current price|not bought/.test(e.message||'')) {
      if(++failedBuysInRow>=breakerFails && breakerFails>0) { failedBuysInRow=0; buyCooldownUntil=Date.now()+cooldownMs; setTimeout(()=>!stopped&&engine?.event('breaker',{message:`${breakerFails} buys failed in a row (last: ${String(e.message||'').slice(0,120)}). No new buys for ${cooldownMs/60000} min; sells and exit rules keep running.`}),0); }
    }
    e=clean(e); console.log(JSON.stringify(e)); fs.appendFileSync(k.config.logFile,JSON.stringify(e)+'\n',{mode:0o600});
    // Alerts off mutes everything except a LIVE trade whose outcome is unknown (real money at risk).
    const muted = engine?.d.alertsOff && !(c.mode==='live' && e.type==='unresolved');
    const a = !demo && k.notify && !muted ? alertFor(e,c.mode,k.config.leaderLabel) : null;
    if (a) {
      // Name the coin from Solscan when available; never delay an alert by more than 1.5 s for it.
      const label = e.mint && k.tokenLabel ? Promise.race([k.tokenLabel(e.mint).catch(()=>null), new Promise(r=>setTimeout(()=>r(null),1500))]) : Promise.resolve(null);
      label.then(l=>{ if(l){ a.title=a.title.replace(e.mint.slice(0,6)+'…',l); a.body=l+'\n'+a.body; } return k.notify(a); }).catch(()=>{});
    }
    if (c.mode==='paper') paperExits(e);
    // Every bot buy (paper or live) gets a 15 s study: re-priced each second, then one detailed alert.
    if (e.type==='confirmed' && e.side==='buy') scheduleMaxHold?.(e.mint);
    if (study && e.type==='confirmed' && e.side==='buy') { const fo=fillOf(e.mint); study.start({mint:e.mint,cost:-e.solDelta,raw:e.rawDelta,entryPrice:fo.entryPrice,fill:fo,his:{...(refFor(e.mint)||{}),first:leaderBuys.get(e.mint)||null,latency:latencyOf(e.mint)}}); const lp=pipe.get(hisKey(copiedSig.get(e.mint)||lastSig.get(e.mint)||'unknown',e.mint))||{}; setTimeout(()=>crowdFor(e.mint,{landSlot:lp.landSlot??null,ownSig:c.mode==='live'?e.signature||null:null,landVSol:lp.landVSol??null}),number('CROWD_DELAY_MS',3000)).unref?.(); }
    // RESEARCH: a Decu buy the bot did NOT take is still studied (no trade): what it would have done.
    if (study && !demo && ((e.type==='skip' && e.side!=='sell' && e.mint && !/below minimum|already|no bot position|not a pump/.test(e.reason||'')) || (e.type==='failed' && e.side==='buy'))) shadowStudy(e.mint, e.reason||e.message||'not bought');
  };
  // PAPER ONLY: value each paper position at several sell timings (never sends anything).
  const QUICK=String(val('PAPER_QUICK_SELL_SEC','4,5')).split(',').map(Number).filter(x=>x>0);
  const AFTER=String(val('PAPER_AFTER_HIS_SELL_SEC','0,10')).split(',').map(Number).filter(x=>x>=0);
  const valueAt=(mint,label,delayMs)=>setTimeout(async()=>{
    try{
      const st=engine.d.paperStats?.[mint]; if(!st) return;
      const sol=await k.quoteSell(mint,Number(st.raw));
      st.exits[label]= sol==null||!Number.isFinite(sol) ? null : sol*0.995-sideFee(); engine.save();
      if (!study && label===`buy+${QUICK.at(-1)}s` && k.notify && k.config.notifyPaper!==false && !engine.d.alertsOff) {
        const v=st.exits[label], s=paperSummary(engine.d.paperStats).find(x=>x.exit===label);
        Promise.resolve(k.notify({title:`[PAPER] ${v==null?'no price':`${v-st.cost>=0?'+':''}${((v/st.cost-1)*100).toFixed(0)}%`} selling ${QUICK.at(-1)}s after buy`,body:`${mint}\nRunning total (${label}): ${s?`${s.pnlSol>=0?'+':''}${s.pnlSol.toFixed(4)} SOL over ${s.trades} trades, ${s.wins} wins`:'-'}\nNo real money used.`,priority:2,tags:['test_tube']})).catch(()=>{});
      }
    }catch{}
  },Math.max(0,delayMs)).unref?.();
  const paperExits=e=>{
    if(e.type==='confirmed'&&e.side==='buy'){
      (engine.d.paperStats ||= {})[e.mint]={cost:-e.solDelta,raw:e.rawDelta,at:Date.now(),exits:{}};
      for(const s of QUICK) valueAt(e.mint,`buy+${s}s`,s*1000);
    }
    if(e.type==='leader-sold'&&engine.d.paperStats?.[e.mint]) for(const s of AFTER) valueAt(e.mint,`his-sell+${s}s`,s*1000);
  };
  let engine, scheduleMaxHold=null, goal=null;
  const maxHoldMs=number('MAX_HOLD_SEC',15)*1000;
  // Decu's FIRST buy of each coin (for PCAT and the entry premium). Bounded.
  const leaderBuys=new Map();
  // EXECUTION LATENCY: one timestamp per stage of each copy (ms since epoch unless noted):
  //  hisTime (his on-chain clock, whole seconds) · hisSlot · seenAt (our websocket/poll got it) ·
  //  decodedAt · buildStart · builtAt · sentAt (live) · landedAt · landSlot · simulatedMs (paper wait)
  // Keyed by HIS transaction: when Decu buys a coin twice and the bot copies the later buy, timing
  // and entry premium are measured against the buy that was copied, not his first one.
  const pipe=new Map(), copiedSig=new Map(), lastSig=new Map(), hisBySig=new Map();
  const hisKey=(sig,mint)=>`${sig}:${mint}`;
  const stampSig=(sig,mint,key,v=Date.now())=>{ const id=hisKey(sig,mint); let p=pipe.get(id); if(!p){ p={}; pipe.set(id,p); if(pipe.size>1000) pipe.delete(pipe.keys().next().value); } if(p[key]==null) p[key]=v; return p; };
  const stamp=(mint,key,v=Date.now())=>stampSig(copiedSig.get(mint)||lastSig.get(mint)||'unknown',mint,key,v);
  // The Decu buy a bot buy refers to: the one it copied, else his latest seen buy, else his first copyable one.
  const refFor=mint=>{ const sig=copiedSig.get(mint)||lastSig.get(mint); return (sig&&hisBySig.get(hisKey(sig,mint)))||leaderBuys.get(mint)||null; };
  const fillOf=mint=>{ const p=pipe.get(hisKey(copiedSig.get(mint)||lastSig.get(mint)||'unknown',mint))||{}; return {entryPrice:p.entryPrice??null, premiumAtBuild:p.premiumAtBuild??null, premiumAtFill:p.premiumAtFill??null, buyFeeSol:p.buyFeeSol??null, actualFill:!!p.actualFill}; };
  const latencyOf=mint=>{
    const p=pipe.get(hisKey(copiedSig.get(mint)||lastSig.get(mint)||'unknown',mint)); if(!p) return null;
    const d=(a,b)=>p[a]!=null&&p[b]!=null?Math.round(p[b]-p[a]):null;
    return {route:p.route||null, source:p.source||null, simulatedMs:p.simulatedMs??null,
      detectMs:p.hisTime&&p.seenAt?Math.round(p.seenAt-p.hisTime*1000):null, // his clock is whole seconds: about ±500 ms
      decodeMs:d('seenAt','decodedAt'), decideMs:d('decodedAt','buildStart'), buildMs:d('buildStart','builtAt'),
      sendMs:d('builtAt','sentAt'), landMs:d(p.sentAt!=null?'sentAt':'builtAt','landedAt'), botMs:d('seenAt','landedAt'),
      blocksAfter:p.hisSlot&&p.landSlot?p.landSlot-p.hisSlot:null, blocksEstimated:!!p.slotEstimated,
      // detection in BLOCKS (exact; no clock rounding): the block the bot was on when it saw his trade
      detectBlocks:p.hisSlot&&p.seenSlot!=null?Math.max(0,p.seenSlot-p.hisSlot):null};
  };
  // CROWD COUNTER (speed test by on-chain order): the trades by others that landed on the coin's curve between
  // Decu's buy and yours = your place in line. One getSignaturesForAddress on the curve, ~3 s after the buy
  // (or the skipped buy's quote), never on the trading path. LIVE: exact (your own transaction is in the list);
  // PAPER: every trade up to the block the paper buy is counted as landing in. crowd SOL (paper): SOL others
  // put into the curve in between (the curve before your buy minus the curve after his).
  const crowdFor=async(mint,{landSlot=null,ownSig=null,landVSol=null}={})=>{
    if(demo || val('CROWD_COUNT','true')==='false' || !k.findProgramAddress || !study) return;
    const sig=copiedSig.get(mint)||lastSig.get(mint), his=sig?hisBySig.get(hisKey(sig,mint)):null, p=pipe.get(hisKey(sig||'unknown',mint))||{};
    if(!sig || (!ownSig && !Number.isInteger(landSlot))) return;
    try {
      // a coin on PumpSwap trades in its pool, not on its (finished) curve
      const curvePk=(await k.graduatedPool?.(mint).catch(()=>null)) || k.findProgramAddress([Buffer.from('bonding-curve'),Buffer.from(k.b58decode(mint))],PUMP)[0];
      const list=(await k.rpc('getSignaturesForAddress',[curvePk,{until:sig,limit:100,commitment:'confirmed'}],4000))||[];
      const mineAt=ownSig?list.findIndex(x=>x.signature===ownSig):-1;
      const ahead=(mineAt>=0?list.slice(mineAt+1):list.filter(x=>Number.isInteger(landSlot)&&x.slot<=landSlot)).filter(x=>!x.err&&x.signature!==ownSig);
      const hisAt=his?.time, landAt=p.landedAt?p.landedAt/1000:Date.now()/1000;
      study.note(mint,{crowd:{trades:ahead.length,place:ahead.length+1,slots:Number.isInteger(landSlot)&&Number.isInteger(p.hisSlot)?landSlot-p.hisSlot:null,
        seconds:hisAt?Math.max(0,Math.round((landAt-hisAt)*10)/10):null,sol:landVSol>0&&his?.vSol>0?Math.round((landVSol-his.vSol)/1e6)/1e3:null,exact:mineAt>=0,capped:list.length>=100}});
    } catch {}
  };
  // HOLDER RULE (your strategy): a market cap needs enough money in the holders' hands to hold up.
  // HOLDER_RULES "mcapUsd:heldUsd": the coins held by every wallet except the dev (and the curve) must be
  // worth at least $1000 at a $10k market cap, $2500 at $20k, $4000 at $30k. Less = RISKY.
  const holderRuleCfg = String(val('HOLDER_RULES','10000:1000,20000:2500,30000:4000')).split(',').map(x=>x.split(':').map(Number)).filter(([a,b])=>a>0&&b>0).sort((a,b)=>a[0]-b[0]);
  // the dev comes from Decu's trade event (written by pump.fun itself); the curve account is the fallback
  const holderSample = mint => k.holderStats(mint,{creator:creators.get(mint)}).catch(()=>null);
  // LIVE CURVE PUSHES: the latest state of each held coin's bonding curve, as the websocket pushed it. Used first
  // (no data request) while its subscription is live; a price request that fails falls back to a push from the
  // last PUSH_FALLBACK_MS (5000) instead of counting as "no price".
  const pushedCurves=new Map();
  const pushedSell=(mint,raw,{maxAgeMs=null}={})=>{
    const x=pushedCurves.get(mint); if(!x || x.curve.complete || !k.curveSell) return null;
    if(maxAgeMs!=null) return Date.now()-x.at<=maxAgeMs ? k.curveSell(x.curve,raw) : null;
    const since=x.sub?.readyAt?.(); if(!x.sub?.ready?.() || (since!=null && x.at<since)) return null;
    return k.curveSell(x.curve,raw);
  };
  const pushFallbackMs=number('PUSH_FALLBACK_MS',5000);
  // the study prices from the live push when it can, else one request (shared with others at that moment)
  const studyQuote=async(mint,raw)=>pushedSell(mint,raw) ?? await k.quoteSell(mint,raw);
  const studyFile=val('STUDY_FILE',path.resolve(`study-${c.mode}.jsonl`)), brainFile=val('BRAIN_FILE',path.join(path.dirname(studyFile),`brain-memory-${c.mode}.json`));
  // GITHUB_BACKUP_TOKEN: a GitHub token for ONE repo (contents read/write). Off without it.
  const brainBackup=demo?null:createBackup({token:val('GITHUB_BACKUP_TOKEN',''),repo:val('GITHUB_BACKUP_REPO','FutureMillionaire69420/DECU-BOT-RENDER-'),branch:val('GITHUB_BACKUP_BRANCH',`brain-backup-${c.mode}`),log:m=>console.log(m)});
  if(brainBackup) await restoreIfEmpty({backup:brainBackup,memoryFile:brainFile,journalFile:studyFile,log:m=>console.log(m)}).catch(()=>{});
  const study = demo || val('STUDY','true')==='false' || !k.quoteSell ? null : createStudy({
    file:studyFile, onRecord:r=>thinking?.onTrade(r), quoteSell:studyQuote, mode:c.mode, buySol:c.buySol,
    feeSol:()=>sideFee(), reportPcts, holderRule:holderRuleCfg, sampleHolders:k.holderStats&&!demo?holderSample:null, windowSec:number('STUDY_WINDOW_SEC',15), tailSec:number('DIP_WINDOW_SEC',60), poolFee:(k.config.pumpFeePct ?? 1.25)/100, bandPct:number('BAND_PCT',10)/100, notesOpts:{stopLossPct:number('STOP_LOSS_PCT',20),gainGatePct:number('GAIN_GATE_PCT',15),maxPayPct:filterPct}, learnOpts:{gateSec:number('MAX_HOLD_SEC',15),maxPayPct:filterPct,reportEvery:number('LEARN_REPORT_EVERY',10),digestHours:number('LEARN_DIGEST_HOURS',24)}, label:k.config.leaderLabel,
    skippedAlerts:val('SKIPPED_ALERTS','false'), coinCharts:val('COIN_CHARTS','true')!=='false', meta:k.tokenMeta||null, notify:k.notify?(a=>engine?.d.alertsOff?null:k.notify(a)):null, log:m=>engine?.event('connection',{message:m})});
  if(study) {
    let version='0'; try { version=JSON.parse(fs.readFileSync(new URL('./package.json',import.meta.url),'utf8')).version; } catch {}
    thinking=createThinkingBrain({docs:[['Bot/Changes (newest at the bottom).md','CHANGES-V3.md'],['Bot/Going live.md','GO-LIVE.md'],['Bot/Obsidian setup.md','OBSIDIAN.md']].map(([p,f])=>({path:p,file:fileURLToPath(new URL('./'+f,import.meta.url))})),file:brainFile,study,mode:c.mode,buySol:c.buySol,rules,defaults:ruleDefaults,version,solUsd,backup:brainBackup,journalFile:studyFile,
      notify:k.notify?(a=>engine?.d.alertsOff?null:k.notify(a)):null, autoTune:c.mode==='paper'&&val('BRAIN_AUTOTUNE','true')!=='false', veto:c.mode==='paper'&&val('BRAIN_VETO','true')!=='false',
      bankrollUsd:number('BRAIN_BANKROLL_USD',1000), goalUsd:number('BRAIN_GOAL_USD',1000), vaultDir:val('SECOND_BRAIN_DIR',path.join(path.dirname(studyFile),`second-brain-${c.mode}`)), vaultSyncMin:number('VAULT_SYNC_MIN',5), noteCharts:val('NOTE_CHARTS','true')!=='false', analysisEveryMin:number('ANALYSIS_CHARTS_EVERY_MIN',15), vaultBackfill:number('VAULT_BACKFILL',300),
      // GITHUB_VAULT_TOKEN + GITHUB_VAULT_REPO (owner/name): a PRIVATE repository just for the brain's notes, pulled by Obsidian's Git plugin
      gitSync:demo?null:createGitSync({token:val('GITHUB_VAULT_TOKEN',''),repo:val('GITHUB_VAULT_REPO',''),branch:val('GITHUB_VAULT_BRANCH','main'),log:m=>console.log(m)}), poolFee:(k.config.pumpFeePct ?? 1.25)/100, brainPerDay:number('NTFY_BRAIN_PER_DAY',60), gateSec:number('MAX_HOLD_SEC',15), log:m=>console.log(m)});
    if(c.mode==='paper' && JSON.stringify(rules)!==JSON.stringify(ruleDefaults)) console.log(`brain: paper rules restored from memory: premium cap ${rules.maxPayPct}% · stop -${rules.stopLossPct}% · gate +${rules.gainGatePct}% (settings: ${ruleDefaults.maxPayPct}% / -${ruleDefaults.stopLossPct}% / +${ruleDefaults.gainGatePct}%)`);
  }
  // DIP vs FCAT DUEL (duel.mjs): two more PAPER traders, side by side on the same Decu buys, each with its own
  // settings, paper balance, ledger and brain. PAPER ONLY: never built in live (or demo), never touches the
  // engine, its rules or the study; it only reads. DUEL=off turns it off. HOLDER_RELAX=off undoes the relaxed
  // holder-rule experiment (both traders then use your baseline HOLDER_RULES).
  // the official pump.fun Developer API (READ-ONLY; never trades): on only when PUMP_API_KEY is set on the server
  const pumpApi = demo ? null : createPumpApi({key:val('PUMP_API_KEY','')});
  const duel = c.mode!=='paper' || demo || val('DUEL','on')==='off' || !k.readCurve || !k.rpc ? null : (()=>{ try {
    const vdir=val('SECOND_BRAIN_DIR',path.join(path.dirname(studyFile),`second-brain-${c.mode}`));
    return createDuel({k, mode:c.mode, dir:path.dirname(studyFile), landMs:k.config.paperLandMs ?? number('PAPER_LAND_MS',1000), sideFee, poolFee, pumpSwapFee:number('PUMPSWAP_FEE_PCT',k.config.pumpFeePct ?? 1.25)/100, solUsd,
      holderRules:holderRuleCfg, creatorOf:m=>creators.get(m), leader:k.config.leader, timezone:c.timezone||'America/New_York', startBalanceSol:number('DUEL_BALANCE_SOL',3), holderWaitMs:number('DUEL_HOLDER_WAIT_MS',2500),
      holderSnapSec:String(val('DUEL_HOLDER_SNAP_SEC','0,60')).split(',').map(Number).filter(x=>x>=0), minUsd:number('DUEL_MIN_USD',20), powered:false,
      relax:{on:val('HOLDER_RELAX','on')!=='off', target:1+number('HOLDER_RELAX_MORE_PCT',70)/100, floorUsd:number('HOLDER_RELAX_FLOOR_USD',500), tightShare:number('HOLDER_TIGHT_REJECT_PCT',30)/100, window:200, minSamples:20, every:5},
      autoTune:val('DUEL_AUTOTUNE','true')!=='false', brainEveryMin:number('DUEL_BRAIN_EVERY_MIN',10), watchMin:number('DUEL_WATCH_MIN',10), launchRate:()=>ppFeed?.launchRate?.() ?? null,
      notes:{vault:createVault(vdir,{log:m=>console.log(m)}), gitSync:createGitSync({token:val('GITHUB_VAULT_TOKEN',''),repo:val('GITHUB_VAULT_REPO',''),branch:val('GITHUB_VAULT_BRANCH','main'),log:m=>console.log(m)}), everyMin:number('DUEL_NOTES_EVERY_MIN',5)},
      log:m=>console.log(m)});
  } catch(e) { console.log('duel: not started: '+e.message); return null; } })();
  // A Decu buy the bot did not take (filtered, paused, style off, too late, failed): still priced
  // every second for 15 s from a quote of the same size, so the research data has no survivor bias.
  // Read-only; one quote per skipped buy, never on the trading path.
  const shadowDone=new Set();
  const shadowStudy=async(mint,reason)=>{
    try {
      const his=refFor(mint);
      if(!study || !his || his.usd<c.minLeaderUsd || shadowDone.has(mint) || study.active.has(mint) || engine.d.positions[mint]) return;
      shadowDone.add(mint); if(shadowDone.size>2000) shadowDone.delete(shadowDone.values().next().value);
      const q=await k.quoteBuy(mint,c.buySol*0.995);
      if(!q?.raw) return;
      const slotNow=k.stream?.slot?.()??null;
      if(study.start({mint,cost:c.buySol+sideFee(),raw:String(q.raw),entryPrice:netPrice(c.buySol*0.995,q.raw),his:{...his,first:leaderBuys.get(mint)||null,latency:latencyOf(mint)},shadow:String(reason).slice(0,160)})) setTimeout(()=>crowdFor(mint,{landSlot:slotNow,landVSol:q.vSol??null}),number('CROWD_DELAY_MS',3000)).unref?.();
    } catch {}
  };
  const receipt = async job => {
    const tx = await k.getTransaction(job.signature,2);
    if (!tx) return {status:'unresolved',error:'confirmed receipt not available yet'};
    if(tx.meta.err) return {status:'failed',error:JSON.stringify(tx.meta.err)};
    const idx=tx.transaction.message.accountKeys.findIndex(x=>(typeof x==='string'?x:x.pubkey)===k.kp.publicKey);
    if(idx<0) return {status:'unresolved',error:'wallet absent from receipt'};
    const sum = rows => (rows||[]).filter(x=>x.owner===k.kp.publicKey && x.mint===job.mint).reduce((a,x)=>a+BigInt(x.uiTokenAmount.amount),0n);
    const rawDelta=sum(tx.meta.postTokenBalances)-sum(tx.meta.preTokenBalances);
    if ((job.side==='buy' && rawDelta<=0n) || (job.side==='sell' && (rawDelta>=0n || -rawDelta>BigInt(job.raw)))) return {status:'unresolved',error:'receipt token delta does not match intended trade'};
    if(job.side==='buy' && Number.isInteger(tx.slot)) stamp(job.mint,'landSlot',tx.slot);
    // ACTUAL fill (live): the bot spends exactly job.sol into the trade, so its real price vs price is
    // job.sol after the pool fee / tokens received. Wallet change minus that = fees actually paid.
    if(job.side==='buy' && rawDelta>0n) { const lp=pipe.get(hisKey(copiedSig.get(job.mint)||lastSig.get(job.mint)||'unknown',job.mint)); const p=stamp(job.mint,'entryPrice',netPrice(job.sol,Number(rawDelta),lp?.feeFrac??poolFee)); p.buyFeeSol??=Math.max(0,-(tx.meta.postBalances[idx]-tx.meta.preBalances[idx])/1e9-job.sol); p.actualFill=true; }
    return {status:'confirmed',rawDelta:rawDelta.toString(),solDelta:(tx.meta.postBalances[idx]-tx.meta.preBalances[idx])/1e9};
  };
  const paperFill = async job => {
    const waitMs=demo?20:k.config.paperLandMs;
    await new Promise(r=>setTimeout(r,waitMs));
    const fee=sideFee();
    if(job.side==='buy') {
      const liveSlot=k.stream?.slot?.();
      const slotP=!demo&&liveSlot==null&&k.rpc?k.rpc('getSlot',[{commitment:'processed'}]).catch(()=>null):Promise.resolve(liveSlot??null);
      const q=demo?{raw:Math.floor(job.sol*1e9)}:await k.quoteBuy(job.mint,job.sol*0.995);
      if(!q?.raw) return {status:'failed',error:'no paper buy quote'};
      const pp=stamp(job.mint,'landedAt'); pp.simulatedMs=waitMs; const sl=await slotP; if(Number.isInteger(sl)) { pp.landSlot??=sl; pp.slotEstimated=true; }
      const ref=refFor(job.mint), maxPay=rules.maxPayPct/100;
      if(maxPay>0 && !(ref?.sol>0 && ref.raw>0)) return {status:'failed',error:"no Decu price to check the entry premium against: not bought (fail-closed)"};
      const entry=netPrice(job.sol*0.995,q.raw); pp.entryPrice=entry; pp.buyFeeSol=fee; if(q.vSol>0) pp.landVSol=q.vSol;
      if(maxPay>0) { const gap=entry/(ref.sol/ref.raw)-1; pp.premiumAtFill=gap; if(gap>maxPay) return {status:'failed',error:`entry premium ${Math.round(gap*100)}% above Decu's price (limit ${Math.round(maxPay*100)}%): not bought`}; }
      // THE BRAIN (paper only): skip a buy it clearly expects to lose, once its predictions beat guessing
      if(thinking && ref?.sol>0 && ref.raw>0) { const t=Date.parse(new Date().toISOString()), why=thinking.gate({mint:job.mint,time:new Date(t).toISOString(),hisSol:ref.sol,entryGap:entry/(ref.sol/ref.raw)-1,delaySec:ref.time?Math.round((t/1000-ref.time)*10)/10:null,latency:latencyOf(job.mint),ctx:{recent10m:(study?.records||[]).filter(r=>{const u=Date.parse(r.time);return u<t&&t-u<=600e3;}).length}}); if(why) return {status:'failed',error:why}; }
      if(job.quoteRaw && q.raw<job.quoteRaw/(1+k.config.slippagePct/100)) return {status:'failed',error:'paper landing price exceeded slippage limit'};
      return {status:'confirmed',rawDelta:BigInt(Math.floor(q.raw)).toString(),solDelta:-job.sol-fee};
    }
    // PAPER: assemble the same local sell live would send (not signed, never sent): proves the sell desk
    // works on every paper exit before any real money depends on it.
    if(desk && !demo && desk.kit(job.mint)) { try { const f=fee(); desk.build({mint:job.mint,raw:job.raw,slippagePct:sellSlippagePct,blockhash:'11111111111111111111111111111111',priorityLamports:Math.round(f.priorityFeeSol*1e9),tipAccount:k.TIP_ACCOUNTS?.[0]||null,tipLamports:Math.round(f.tipSol*1e9),closeAccount:job.chainRaw!=null&&job.raw===job.chainRaw,global:null,unknownFlagsOk:true}); status.paperSellBuilds=(status.paperSellBuilds||0)+1; } catch(e) { desk.stats.lastError=String(e?.message||e).slice(0,160); } }
    let sol=demo?Number(job.raw)/1e9:await k.quoteSell(job.mint,Number(job.raw)).catch(()=>null);
    if(!demo && !Number.isFinite(sol)) { sol=pushedSell(job.mint,Number(job.raw),{maxAgeMs:pushFallbackMs}); if(Number.isFinite(sol)) status.priceChecks.pushFallback=(status.priceChecks.pushFallback||0)+1; }
    if(sol===null || !Number.isFinite(sol)) return {status:'failed',error:'no paper sell quote'};
    return {status:'confirmed',rawDelta:(-BigInt(job.raw)).toString(),solDelta:sol*0.995-fee};
  };
  let cachedBalance=null;
  const buyCtx=new Map(), creators=new Map(); // creators: each coin's dev, from Decu's own trade event (for the holder rule)
  const helpers = k.findProgramAddress ? {findProgramAddress:k.findProgramAddress,ata:k.ata,b58decode:k.b58decode,b58encode:k.b58encode} : null;
  const local = c.mode==='live' && val('LOCAL_BUILD','true')!=='false' && helpers ? {
    helpers, blockhash:startBlockhashCache(k.rpc,{intervalMs:number('BLOCKHASH_REFRESH_MS',3000),log:m=>status.lastError=m}), global:null,
  } : null;
  // THE SELL DESK (pumpbuild.mjs): one for the whole run, shared with the local buy builder. A coin is armed
  // the moment it is bought (same trade context as the buy), kept current by pushed prices and (live) a
  // pushed token balance, and disarmed only when fully sold. LOCAL_SELL=false: PumpPortal builds every sell.
  const desk = !demo && helpers && val('LOCAL_SELL','true')!=='false' ? createSellDesk({helpers, watchAccount: c.mode==='live' ? (pk,cb)=>k.stream?.watchAccount?.(pk,cb) ?? null : null}) : null;
  // paper has no wallet key: its sells are only assembled (never signed or sent), with a placeholder address
  const sellUser = c.mode==='live' ? k.kp?.publicKey : (k.b58encode ? k.b58encode(Buffer.alloc(32,1)) : null);
  const kitFrom = mint => { const ctx=buyCtx.get(mint), p=engine?.d.positions[mint];
    return {tokenProgram:ctx?.tokenProgram ?? p?.tokenProgram, creator:ctx?.creator ?? p?.creator, mayhem:ctx?.mayhem, cashback:ctx?.cashback, feeBps:ctx?.feeBps, creatorFeeBps:ctx?.creatorFeeBps, user:sellUser,
      ...(ctx ? {curve:{vSol:ctx.vSol,vTok:ctx.vTok,complete:false,creator:ctx.creator,mayhem:ctx.mayhem},curveAt:ctx.at} : {})}; };
  const armSell = mint => (desk && sellUser ? desk.arm(mint, kitFrom(mint)) : null);
  // a coin held from before (restart, or bought before this version): token program from its mint account,
  // creator / flags / price from its curve. One or two reads, once.
  const armFromChain = async mint => {
    const kit=armSell(mint); if(!kit) return null;
    if(!kit.tokenProgram) { const r=await k.rpc('getAccountInfo',[mint,{encoding:'base64',commitment:'confirmed'}],4000).catch(()=>null); const owner=r?.value?.owner; if(owner===TOKEN_2022||owner===TOKEN) desk.arm(mint,{tokenProgram:owner}); }
    const cv=k.readCurve ? await k.readCurve(mint).catch(()=>null) : null; if(cv) { desk.update(mint,cv); desk.arm(mint,{creator:cv.creator}); }
    return desk.kit(mint);
  };
  // A buy with no trade event of his yet (PumpPortal's feed saw it first): the coin's creator, flags, price
  // and token program from ONE read of its curve and mint (processed: includes his buy). Saves PumpPortal's
  // round trip and its 0.5% fee.
  const ctxFromChain=async mint=>{
    if(!helpers) return null;
    const curvePk=k.findProgramAddress([Buffer.from('bonding-curve'),Buffer.from(k.b58decode(mint))],PUMP)[0];
    const r=await k.rpc('getMultipleAccounts',[[curvePk,mint],{encoding:'base64',commitment:'processed'}],1500);
    const [cv,mi]=r?.value||[], curve=cv?.data?.[0]?decodeBondingCurve(cv.data[0],k.b58encode):null;
    if(!curve || curve.complete || !quotedInSol(curve) || !curve.creator || ![TOKEN,TOKEN_2022].includes(mi?.owner)) return null;
    const ctx={mint,creator:curve.creator,tokenProgram:mi.owner,mayhem:!!curve.mayhem,cashback:!!curve.cashback,vSol:curve.vSol,vTok:curve.vTok,
      feeBps:local?.global?.feeBps,creatorFeeBps:local?.global?.creatorFeeBps,at:Date.now(),from:'chain'};
    if(!buyCtx.has(mint)) remember(buyCtx,mint,ctx); if(!creators.has(mint)) remember(creators,mint,curve.creator);
    return buyCtx.get(mint);
  };
  const refreshGlobal=()=>local && !engine?.d.dataOff && readGlobal(k.rpc,local.helpers).then(g=>{local.global=g;}).catch(e=>{status.lastError='pump.fun global: '+e.message;});
  refreshGlobal();
  const globalTimer=local?setInterval(refreshGlobal,600_000):null; globalTimer?.unref?.();
  const adapter = {
    // Wallet balance is refreshed every 10 s in the background; sizing uses it if under 15 s old.
    // The full simulation before every send still checks the real balance.
    balance:async()=>(cachedBalance && Date.now()-cachedBalance.at<15_000 ? cachedBalance.sol : (cachedBalance={sol:await k.getBalanceSol(k.kp.publicKey),at:Date.now()}).sol),
    tokens: async mint => {
      // the wallet's balance of the coin is pushed while it is held: no round trip before a sell
      const pushed=desk?.balance(mint); if(pushed!=null) { status.pushedBalances=(status.pushedBalances||0)+1; return pushed.toString(); }
      const r=await k.rpc('getTokenAccountsByOwner',[k.kp.publicKey,{mint},{encoding:'jsonParsed',commitment:'confirmed'}]);
      return r.value.reduce((a,x)=>a+BigInt(x.account.data.parsed.info.tokenAmount.amount),0n).toString();
    },
    build: async job => {
      if(c.mode!=='live') {
        let quoteRaw;
        // Like the live local builder: the expected tokens come from Decu's own trade event (his curve
        // state after his buy), no network. A buy seen without his trade event asks the chain instead.
        const ctx=job.side==='buy' && !demo ? buyCtx.get(job.mint) : null;
        if(ctx) { try { quoteRaw=Number(tokensOut(ctx,Math.floor(job.sol*0.995*1e9))); } catch { quoteRaw=undefined; } }
        if(job.side==='buy' && !demo && !(quoteRaw>0)) {const q=await k.quoteBuy(job.mint,job.sol*0.995);if(!q?.raw)throw new Error('no paper build quote');quoteRaw=q.raw;}
        return {signature:'paper-'+crypto.randomUUID(),quoteRaw};
      }
      // SOL balance from the 10 s cache for buys AND sells (a sell only checks it covers the fees; the
      // simulation before sending checks the real wallet)
      let balance=await adapter.balance();
      if(job.side==='buy' && balance-job.reserveSol<c.reserve) throw new Error('fresh balance insufficient for fees/reserve');
      // a sell needs SOL for its fees (both builders): a short cached balance is read again before refusing
      if(job.side==='sell') { const sf=fee(), need=c.reserve+sf.tipSol+sf.priorityFeeSol; if(balance<need) { cachedBalance=null; balance=await adapter.balance(); if(balance<need) throw new Error('insufficient SOL for sell fees'); } }
      // FASTEST: build the buy locally from his trade event (no PumpPortal round trip, no waiting
      // for a blockhash). Same safety check and full simulation as every other trade.
      if(job.side==='buy' && local) {
        let ctx=buyCtx.get(job.mint); const blockhash=local.blockhash?.get();
        if(!ctx && blockhash && local.global) { ctx=await ctxFromChain(job.mint).catch(()=>null); if(ctx) status.chainCtx=(status.chainCtx||0)+1; }
        if(ctx && blockhash && local.global) {
          try {
            const t0=Date.now();
            const f=fee(), tip=f.tipSol>0 ? k.TIP_ACCOUNTS[Math.floor(Math.random()*k.TIP_ACCOUNTS.length)] : null;
            const ref=refFor(job.mint), maxPay=rules.maxPayPct/100;
            // the chain enforces the max-pay guard: the buy fails (fee only) if the price ran past it
            if(maxPay>0 && !(ref?.sol>0 && ref.raw>0)) throw new Error('no Decu price to check the entry premium against: not bought (fail-closed)');
            // price vs price: the SOL that reaches the curve (after the pool + creator fee in HIS trade event)
            const feeFrac=Number((ctx.feeBps??0n)+(ctx.creatorFeeBps??0n))/10000 || poolFee;
            const minTokensFloor=maxPay>0 ? BigInt(Math.floor(job.sol*(1-feeFrac)/((ref.sol/ref.raw)*(1+maxPay)))) : 0n;
            stamp(job.mint,'feeFrac',feeFrac);
            const {bytes}=buildBuyTransaction({user:k.kp.publicKey,minTokensFloor,ctx:{...ctx,feeRecipient:pickFeeRecipient(local.global,ctx.mayhem),buybackRecipient:pickBuybackRecipient(local.global)},lamports:Math.floor(job.sol*1e9),slippagePct:k.config.slippagePct,blockhash,priorityLamports:Math.round(f.priorityFeeSol*1e9),tipAccount:tip,tipLamports:Math.round(f.tipSol*1e9)},local.helpers);
            const signed=k.signTransaction(bytes,k.kp);
            // its sell is armed (and its token balance watched) while the safety check below waits on the
            // network: ready before the buy lands, at no cost to the buy (not if the buy already failed)
            setImmediate(()=>{ try { if(engine.d.jobs[job.mint] || BigInt(engine.d.positions[job.mint]?.raw||'0')>0n) armSell(job.mint); } catch {} });
            await k.validateTrade(signed.bytes,job,balance,f.priorityFeeSol+f.tipSol);
            status.localBuilds=(status.localBuilds||0)+1; status.lastLocalBuildMs=Date.now()-t0;
            return {signature:signed.signature,bytes:signed.bytes.toString('base64'),blockhash,built:'local'};
          } catch(e) { engine.event('connection',{message:'local build failed, using PumpPortal: '+e.message}); }
        }
      }
      // LOCAL SELL: from the desk, no PumpPortal round trip. The freshest price: the pushed curve if under
      // 3 s old, else read now (one RPC). Sells the whole on-chain balance -> also closes the token account
      // (rent back); if that close is refused by the simulation, the same sell again without it; then PumpPortal.
      if(job.side==='sell' && local && desk) {
        try {
          const t0=performance.now();
          let kit=desk.kit(job.mint); if(!kit?.tokenProgram || !kit?.creator) kit=await armFromChain(job.mint);
          if(['no curve state','curve state too old','curve flags unknown'].includes(desk.blocker(job.mint))) { const cv=k.readCurve?await k.readCurve(job.mint).catch(()=>null):null; if(cv) desk.update(job.mint,cv); }
          const why=desk.blocker(job.mint); if(why) throw new Error(why);
          const blockhash=local.blockhash?.get(); if(!blockhash) throw new Error('no fresh blockhash');
          const f=fee(), tip=f.tipSol>0 ? k.TIP_ACCOUNTS[Math.floor(Math.random()*k.TIP_ACCOUNTS.length)] : null;
          const empties=job.chainRaw!=null && BigInt(job.raw)===BigInt(job.chainRaw) && val('CLOSE_TOKEN_ACCOUNT','true')!=='false';
          let lastErr=null;
          for(const closeAccount of empties?[true,false]:[false]) {
            try {
              const b=desk.build({mint:job.mint,raw:job.raw,slippagePct:sellSlippagePct,blockhash,priorityLamports:Math.round(f.priorityFeeSol*1e9),tipAccount:tip,tipLamports:Math.round(f.tipSol*1e9),closeAccount,global:local.global});
              const signed=k.signTransaction(b.bytes,k.kp);
              await k.validateTrade(signed.bytes,job,balance,f.priorityFeeSol+f.tipSol);
              status.localSells=(status.localSells||0)+1; status.lastLocalSellMs=Math.round(performance.now()-t0); if(closeAccount) desk.stats.closes++;
              return {signature:signed.signature,bytes:signed.bytes.toString('base64'),blockhash,built:'local',closeAccount,minSolOut:String(b.minSolOut)};
            } catch(e) { lastErr=e; if(!closeAccount) break; }
          }
          throw lastErr;
        } catch(e) { desk.stats.fallbacks++; desk.stats.lastError=String(e?.message||e).slice(0,160); engine.event('connection',{message:'local sell build failed, using PumpPortal: '+desk.stats.lastError}); }
      }
      const ppFee=fee();
      const decimals=job.decimals;
      if (job.side==='sell' && (!Number.isInteger(decimals) || decimals<0 || decimals>18)) throw new Error('unknown token decimals');
      // Exact token quantity in decimal text; never sell tokens outside the bot position.
      const raw=job.side==='sell'?job.raw.padStart(decimals+1,'0'):'';
      const amount=job.side==='buy'?job.sol:decimals?raw.slice(0,-decimals)+'.'+raw.slice(-decimals):raw;
      const ref=refFor(job.mint), checkPrem=job.side==='buy' && rules.maxPayPct>0;
      if(checkPrem && !(ref?.sol>0 && ref.raw>0)) throw new Error('no Decu price to check the entry premium against: not bought (fail-closed)');
      const premQ=checkPrem ? k.quoteBuy(job.mint,job.sol*0.995).catch(()=>null) : null;
      let bytes=await k.http('https://pumpportal.fun/api/trade-local',{method:'POST',raw:true,body:{publicKey:k.kp.publicKey,action:job.side,mint:job.mint,amount,denominatedInSol:job.side==='buy'?'true':'false',slippage:job.side==='sell'?sellSlippagePct:k.config.slippagePct,priorityFee:ppFee.priorityFeeSol,pool:'auto'}});
      const pq=await premQ;
      if(checkPrem && !pq?.raw) throw new Error('no current price to check the entry premium: not bought (fail-closed)');
      if(checkPrem) { const prem=netPrice(job.sol*0.995,pq.raw)/(ref.sol/ref.raw)-1; stamp(job.mint,'premiumAtBuild',prem); if(prem>rules.maxPayPct/100) throw new Error(`entry premium ${Math.round(prem*100)}% above Decu's price (MAX_PAY_ABOVE_DECU_PCT ${rules.maxPayPct}%): not bought`); }
      if(ppFee.tipSol>0) bytes=k.addTransferInstruction(bytes,k.TIP_ACCOUNTS[Math.floor(Math.random()*k.TIP_ACCOUNTS.length)],Math.round(ppFee.tipSol*1e9));
      const signed=k.signTransaction(bytes,k.kp);
      await k.validateTrade(signed.bytes,job,balance,ppFee.priorityFeeSol+ppFee.tipSol);
      return {signature:signed.signature,bytes:signed.bytes.toString('base64'),blockhash:k.transactionBlockhash(bytes)};
    },
    send: async job => {
      if(c.mode!=='live') return paperFill(job);
      await k.sendRaw(Buffer.from(job.bytes,'base64'),fee().tipSol>0?[k.senderUrl()]:[]);
      if(job.side==='buy') stamp(job.mint,'sentAt');
      const r=await k.confirm(job.signature);
      if(job.side==='buy') stamp(job.mint,'landedAt');
      if(r.landedFailed) return {status:'failed',error:r.err};
      return r.ok?receipt(job):{status:'unresolved',error:r.err};
    },
    reconcile: async job => {
      if(c.mode!=='live') return {status:'failed',error:'paper trade interrupted; no real transaction sent'};
      const st=(await k.rpc('getSignatureStatuses',[[job.signature],{searchTransactionHistory:true}])).value[0];
      if(st?.err) return {status:'failed',error:JSON.stringify(st.err)};
      if(st && ['confirmed','finalized'].includes(st.confirmationStatus)) return receipt(job);
      if(st) return {status:'unresolved',error:'transaction processed; awaiting confirmation'};
      const valid=await k.rpc('isBlockhashValid',[job.blockhash,{commitment:'finalized'}]);
      if(!valid.value) {
        const tx=await k.getTransaction(job.signature,1);
        if(tx) return receipt(job);
        return {status:'failed',error:'blockhash expired; no transaction in queried chain history'};
      }
      await k.sendRaw(Buffer.from(job.bytes,'base64'),k.config.tipSol>0?[k.senderUrl()]:[]);
      return {status:'unresolved',error:'identical signed transaction rebroadcast'};
    }
  };
  // Time the build stage of every buy (execution-latency breakdown).
  const buildTx=adapter.build;
  adapter.build=async job=>{
    if(job.side==='buy') {
      if(job.sig) copiedSig.set(job.mint,job.sig); if(copiedSig.size>2000) copiedSig.delete(copiedSig.keys().next().value);
      // a new attempt starts with clean timings (an earlier attempt's stamps once made a buy look 111 s slow)
      const pe=pipe.get(hisKey(copiedSig.get(job.mint)||lastSig.get(job.mint)||'unknown',job.mint));
      if(pe?.buildStart!=null) for(const key of ['buildStart','builtAt','sentAt','landedAt','landSlot','slotEstimated','route','simulatedMs','entryPrice','premiumAtFill','premiumAtBuild','buyFeeSol','actualFill','feeFrac']) delete pe[key];
      stamp(job.mint,'buildStart');
    }
    const out=await buildTx(job);
    if(job.side==='buy') { const p=stamp(job.mint,'builtAt'); p.route??=out.built||(c.mode==='live'?'pumpportal':'paper'); }
    return out;
  };
  const engineFile=val('ENGINE_STATE_FILE',path.resolve(`engine-${c.mode}.json`));
  // THE ROLEX GOAL (goal.mjs): the realized profit of every closed position, paper and live, in one file next to the
  // engine state (Render: /var/data/rolex-goal.json, shared by engine-paper.json and engine-live.json). Only LIVE
  // profit counts toward ROLEX_GOAL_USD; paper is the practice meter.
  goal=createGoal({file:demo&&!process.env.GOAL_FILE?null:val('GOAL_FILE',path.join(path.dirname(engineFile),'rolex-goal.json')),goalUsd:number('ROLEX_GOAL_USD',20000),name:val('ROLEX_GOAL_NAME','Rolex GMT-Master II'),timezone:c.timezone||'UTC',log:m=>console.log(m)});
  engine=new Engine({file:engineFile,config:c,adapter,log});
  if(c.mode==='live') {
    const legacy=val('STATE_FILE',path.resolve('state.json'));
    if(fs.existsSync(legacy)) {
      const old=JSON.parse(fs.readFileSync(legacy,'utf8'));
      if(Object.keys(old.live?.copied||{}).length && !Object.keys(engine.d.positions).length) throw new Error('legacy live positions found: reconcile holdings manually before migrating; do not delete state blindly');
    }
  }
  await engine.recover();
  goal.seed(c.mode,engine.d.closedTrades||[],solUsd()); // positions closed before the ledger existed
  // EXIT RULES: every held coin is priced once a second (Helius curve read) until it is sold.
  //  1. STOP_LOSS_PCT (20): down this much at any moment -> sell everything. Both styles
  //     (STOP_LOSS_MANUAL=false keeps manual-sell style hands-off).
  //  2. Auto-sell style, at MAX_HOLD_SEC (15) after DECU'S buy: if the trade reached
  //     +GAIN_GATE_PCT (15) at any point by then -> sell everything; if it never did -> keep
  //     holding until Decu sells (the stop-loss still applies).
  //  3. Auto-sell style, HOLD_LIMIT_SEC (600): sell whatever happens, in case his sell is missed.
  //  His sell always exits at once in auto-sell style (SELL_ALL_ON_LEADER_SELL).
  // STOP_LOSS_FROM=entry (default): the stop measures the coin's own move from the price right after
  // the bot's buy ("organic"), ignoring the fees and price impact already paid. =cost: from cost.
  const stopFromEntry=val('STOP_LOSS_FROM','entry')!=='cost';
  const holdLimitMs=number('HOLD_LIMIT_SEC',600)*1000, stopLossManual=val('STOP_LOSS_MANUAL','true')==='true';
  const monitors=new Map(), failAlerted=new Map();
  // STOP-LOSS RELIABILITY:
  //  - priced every MONITOR_MS (500 ms), each price check gives up after QUOTE_TIMEOUT_MS (1500 ms)
  //  - PRICE_FAIL_ALERT (3) failed checks in a row -> alert; PRICE_FAIL_SELL (6) -> sell anyway
  //    (a coin the bot cannot price may be crashing), 0 = never sell blind
  //  - sells use SELL_SLIPPAGE_PCT (35) so a falling coin still fills; a failed sell is retried
  //    SELL_RETRIES (3) times at once, then "CAN'T SELL" is alerted and the bot keeps trying
  //  - alerts: STOP TRIGGERED -> SELL SENT (live) -> POSITION CLOSED with trigger vs fill
  const monitorMs=number('MONITOR_MS',500), quoteTimeoutMs=number('QUOTE_TIMEOUT_MS',1500);
  const priceFailAlert=number('PRICE_FAIL_ALERT',3), priceFailSell=number('PRICE_FAIL_SELL',6), sellRetries=number('SELL_RETRIES',3);
  exits=new Map();
  const exitNow=(mint,p,rule,pnl,move,attempt=0)=>{
    if(stopped) return Promise.resolve();
    monitors.delete(mint);
    let x=exits.get(mint);
    if(!attempt || !x) { x={rule,trigger:pnl,move,at:Date.now(),attempts:0,unsellableAt:x?.unsellableAt||0}; exits.set(mint,x); engine.event('exit-rule',{mint,rule,pnl,move}); }
    x.attempts=attempt;
    return engine.ingest({sig:`${rule}-${mint}-${p.boughtAt||0}-${++exitSeq}`,side:'sell',mint,soldRaw:'1',beforeRaw:'1',time:Date.now()/1000,decimals:mintDecimals.get(mint)??6,force:true})
      .catch(err=>engine.event('error',{mint,message:`${rule} sell: ${err.message}`}));
  };
  onSellFailed=(mint,message)=>{
    const p=engine.d.positions[mint];
    if(!p || BigInt(p.raw||'0')<=0n || (!engine.d.autoCopy && !stopLossManual)) return;
    const x=exits.get(mint)||{rule:'retry-sell',attempts:0,at:Date.now(),unsellableAt:0}; exits.set(mint,x);
    if(x.attempts<sellRetries) { setTimeout(()=>exitNow(mint,p,x.rule,null,null,x.attempts+1),300).unref?.(); return; }
    if(Date.now()-x.unsellableAt>300_000) { x.unsellableAt=Date.now(); engine.event('unsellable',{mint,attempts:x.attempts+1,message}); }
    x.attempts=0; setTimeout(()=>{ if(!stopped) scheduleMaxHold(mint); },10_000).unref?.(); // keep watching; the stop re-triggers the sell
  };
  // PRICE WATCH per held coin. PUSH first: every change of its bonding curve arrives over the websocket
  // and is evaluated at once (no waiting for the next check). The curve only changes when someone trades,
  // so a pushed state stays current while its subscription is live. POLL as the backup every MONITOR_MS
  // (and for coins that left the curve for PumpSwap, priced by Jupiter).
  status.priceChecks={push:0,poll:0,pollMsLast:null};
  scheduleMaxHold=(mint)=>{
    if(monitors.has(mint) || !k.quoteSell || engine.d.dataOff) return; // power off: no price checks (on: restarted)
    const m={peak:-Infinity,decided:false,fails:0,pushed:null,unwatch:null,busy:false,again:false}; monitors.set(mint,m);
    const alive=()=>monitors.get(mint)===m && !stopped;
    const unwatch=()=>{ try{ m.unwatch?.(); }catch{} m.unwatch=null; };
    if(desk && !desk.kit(mint)) armSell(mint); // e.g. after a restart: re-armed from the saved position
    // (a PumpSwap pool price, curve.pumpswap, never feeds the curve sell builder)
    if(k.watchCurve) { try { m.unwatch=k.watchCurve(mint,(curve,at)=>{ if(!alive()) return unwatch(); m.pushed={curve,at}; pushedCurves.set(mint,{curve,at,sub:m.unwatch}); if(pushedCurves.size>200) pushedCurves.delete(pushedCurves.keys().next().value); if(!curve.pumpswap) desk?.update(mint,curve,at); if(!curve.complete) evaluate('push'); }); } catch { m.unwatch=null; } }
    const valueNow=async(p)=>{
      // a push from before a websocket reconnect may have missed trades made while it was down: poll until the next one
      const since=m.unwatch?.readyAt?.();
      if(m.pushed && !m.pushed.curve.complete && m.unwatch?.ready?.() && !(since!=null && m.pushed.at<since) && k.curveSell) { status.priceChecks.push++; m.polled=false; return k.curveSell(m.pushed.curve,Number(p.raw)); }
      const t0=Date.now();
      let v=await Promise.race([k.quoteSell(mint,Number(p.raw)),new Promise(r=>setTimeout(()=>r(null),quoteTimeoutMs).unref?.())]).catch(()=>null);
      status.priceChecks.poll++; status.priceChecks.pollMsLast=Date.now()-t0; m.polled=true;
      if(!Number.isFinite(v) && m.pushed && !m.pushed.curve.complete && k.curveSell && Date.now()-m.pushed.at<=pushFallbackMs) { v=k.curveSell(m.pushed.curve,Number(p.raw)); status.priceChecks.pushFallback=(status.priceChecks.pushFallback||0)+1; }
      if(!Number.isFinite(v)) status.priceChecks.failed=(status.priceChecks.failed||0)+1;
      return v;
    };
    const evaluate=async(trigger)=>{
      if(!alive()) return unwatch();
      if(m.busy) { m.again=true; return; }
      m.busy=true;
      try {
        const p=engine.d.positions[mint];
        if(!p || BigInt(p.raw)<=0n) { monitors.delete(mint); if(!engine.d.jobs[mint] && !engine.d.queues[mint]?.length) desk?.disarm(mint); return unwatch(); }
        const auto=engine.d.autoCopy, age=Date.now()-(p.boughtAt||Date.now());
        // The 15 s gate counts from DECU'S buy (his on-chain time), not the bot's; bot time if unknown.
        const his=refFor(mint), bought=p.boughtAt||Date.now(), hisMs=his?.time>0 && bought-his.time*1000<=60e3 ? his.time*1000 : bought, sinceHis=Date.now()-hisMs; // >60 s apart: not his matching buy
        let pnl=null;
        const v=await valueNow(p);
        if(Number.isFinite(v) && p.costSol>0) pnl=(v*0.995-sideFee()-p.costSol)/p.costSol;
        if(!alive()) return unwatch();
        if(pnl!=null) { m.peak=Math.max(m.peak,pnl); m.last=pnl; m.value=v; m.lastAt=Date.now(); m.base??=pnl; m.fails=0; status.lastPriceOkAt=Date.now(); }
        else if(trigger==='tick') {
          m.fails++;
          if(m.fails===priceFailAlert && Date.now()-(failAlerted.get(mint)||0)>number('PRICE_FAIL_ALERT_EVERY_SEC',300)*1000) { failAlerted.set(mint,Date.now()); engine.event('price-check-failing',{mint,fails:m.fails,last:m.last??null}); }
          if(priceFailSell>0 && m.fails>=priceFailSell && (auto||stopLossManual)) { unwatch(); return exitNow(mint,p,'no-price',m.last??null,null); }
        }
        const move=pnl==null?null:stopFromEntry?(1+pnl)/(1+m.base)-1:pnl;
        // The stop-loss ALWAYS sells, in both trading styles.
        if(move!=null && rules.stopLossPct>0 && move<=-rules.stopLossPct/100 && (auto||stopLossManual)) { unwatch(); return exitNow(mint,p,'stoploss',pnl,move); }
        if(auto && maxHoldMs>0 && sinceHis>=maxHoldMs && !m.decided) {
          m.decided=true;
          if(m.peak>=rules.gainGatePct/100) { unwatch(); return exitNow(mint,p,'gain-target',pnl); }
          engine.event('exit-rule',{mint,rule:'hold-until-his-sell',pnl,peak:Number.isFinite(m.peak)?m.peak:null});
        }
        if(auto && holdLimitMs>0 && age>=holdLimitMs) { unwatch(); return exitNow(mint,p,'hold-limit',pnl); }
      } finally { m.busy=false; }
      if(m.again && alive()) { m.again=false; return evaluate('push'); }
    };
    // HELIUS CREDITS (balanced): a check answered by the free pushed price costs nothing and runs every MONITOR_MS.
    // One that has to ask Helius runs that fast only while it matters: the first PRICE_FAST_SEC (20) after the buy,
    // or within 8 points of the stop-loss; otherwise every PRICE_CALM_MS (2000).
    const nextIn=()=>{ const p=engine.d.positions[mint], age=Date.now()-(p?.boughtAt||Date.now()), nearStop=Number.isFinite(m.last) && rules.stopLossPct>0 && m.last<=-(rules.stopLossPct-8)/100;
      return m.polled && age>number('PRICE_FAST_SEC',20)*1000 && !nearStop ? number('PRICE_CALM_MS',2000) : monitorMs; };
    const tick=async()=>{ if(!alive()) return unwatch(); await evaluate('tick'); if(alive()) setTimeout(tick,nextIn()).unref?.(); else unwatch(); };
    tick();
  };
  // after a restart, keep watching coins still held (peak unknown: treated as never reached +15%)
  for(const [mint,p] of Object.entries(engine.d.positions)) if(BigInt(p.raw||'0')>0n) scheduleMaxHold(mint);
  const inFlight=new Set(), completed=new Set(), delivered=new Set(), fastDone=new Set(), gapSigs=new Set();
  const runtimeStart=Date.now();
  // GAP REPORT: a Decu trade Solscan saw before Helius. Says what it was, where, how late, and what
  // the bot did; alerts are grouped (one phone message per GAP_ALERT_SEC) so a burst is one alert.
  let gapBuffer=[], gapTimer=null;
  const reportGap=(sig,tx,signals)=>{
    status.gaps++;
    const s0=signals[0], logs=tx.meta?.logMessages||[], venue=k.venueOf?k.venueOf(logs):'?';
    const lateSec=tx.blockTime?Math.round(Date.now()/1000-tx.blockTime):null;
    const action=!s0?'no copyable SOL trade':s0.side==='sell'?(engine.d.positions[s0.mint]?'sell of a coin the bot holds: exit rules applied now':'sell of a coin the bot does not hold'):(!s0.pump&&c.pumpOnly?`buy on ${venue}: skipped (bot copies pump.fun coins only, PUMP_ONLY)`:lateSec!=null&&lateSec>c.maxAge?`buy ${lateSec}s old: too late to copy (limit ${c.maxAge}s)`:'pump.fun buy: processed by the copy rules now');
    const g={leaderSignature:sig,side:s0?.side||'other',mint:s0?.mint||null,sol:s0?.sol??null,venue,lateSec,action};
    engine.event('provider-gap',g); gapBuffer.push(g);
    if(!gapTimer) { gapTimer=setTimeout(()=>{
      gapTimer=null; const list=gapBuffer; gapBuffer=[];
      // GAP_ALERTS (default off): missed-trade reports stay in the log and the dashboard, no phone alert.
      if(demo || !k.notify || engine.d.alertsOff || !list.length || val('GAP_ALERTS','false')!=='true') return;
      const line=x=>`${x.side.toUpperCase()} ${x.mint?x.mint.slice(0,6)+'…':''}${x.sol!=null?` ${x.sol.toFixed(3)} SOL`:''} on ${x.venue}, ${x.lateSec??'?'}s late: ${x.action}`;
      const tag=c.mode==='live'?'':c.mode==='paper'?'[PAPER] ':'[DEMO] ';
      Promise.resolve(k.notify({title:`${tag}Solscan caught ${list.length} Decu trade${list.length>1?'s':''} Helius missed`,body:list.slice(0,8).map(line).join('\n')+(list.length>8?`\n…and ${list.length-8} more`:'')+'\nThe Solscan backup worked; nothing was lost.',priority:list.some(x=>/processed by the copy rules|exit rules/.test(x.action))?4:2,tags:['satellite'],click:`https://solscan.io/tx/${list[0].leaderSignature}`})).catch(()=>{});
    },number('GAP_ALERT_SEC',20)*1000); gapTimer.unref?.(); }
  };
  // Exit rule for the auto-sell style: sell everything at his FIRST sell (SELL_ALL_ON_LEADER_SELL),
  // plus the gain gate MAX_HOLD_SEC (15) after his buy (see EXIT RULES above). 0 = no gate.
  const sellAll=val('SELL_ALL_ON_LEADER_SELL','true')==='true', maxHoldSec=number('MAX_HOLD_SEC',15);
  const mintDecimals=new Map();
  const remember=(map,key,v)=>{map.set(key,v);if(map.size>2000)map.delete(map.keys().next().value);};
  // His reference buy for PCAT / entry gap / max-pay guard: the first one big enough to be copied.
  const recordLeaderBuy=s=>{ const was=hisBySig.get(hisKey(s.sig,s.mint)); remember(hisBySig,hisKey(s.sig,s.mint),{sol:s.sol,raw:Number(s.raw)||0,usd:s.usd,time:s.time,sig:s.sig,vSol:s.vSol??was?.vSol??null,vTok:s.vTok??was?.vTok??null}); remember(lastSig,s.mint,s.sig); const old=leaderBuys.get(s.mint); if(!old || (old.usd<c.minLeaderUsd && s.usd>=c.minLeaderUsd)) remember(leaderBuys,s.mint,{sol:s.sol,raw:Number(s.raw)||0,usd:s.usd,time:s.time}); };
  let lastErrorEventAt=0, hiddenErrors=0;
  const fullPathDelayMs=number('FULL_PATH_DELAY_MS',500);
  // ARBITRAGE BURSTS: his wallet also runs arbitrage through his router, one transaction swapping on two or more
  // venues (PumpSwap, Raydium CLMM, USDC legs) and ending where it started: never a SOL trade the bot copies. On
  // 2026-10-28 02:53 UTC ~100 came in 43 s; downloading them all at once drew 243 Helius calls in a minute, 60
  // refused (HTTP 429), the bot's own fee checks among them. Logs can't prove such a transaction holds no trade
  // of his, so each one is still downloaded, ARB_DOWNLOADS (2) at a time; his one-venue trades never wait.
  const arb={slots:Math.max(1,number('ARB_DOWNLOADS',2)||2),busy:0,queue:[]};
  status.arb={seen:0,waiting:0};
  const arbSlot=()=>arb.busy<arb.slots ? (arb.busy++,Promise.resolve()) : new Promise(r=>{arb.queue.push(r);status.arb.waiting=arb.queue.length;});
  const arbFree=()=>{ const next=arb.queue.shift(); status.arb.waiting=arb.queue.length; if(next) next(); else arb.busy--; };
  // FEED RACE: for each of his trades seen by both, which live feed delivered it first and by how many ms
  // (Helius websocket vs PumpPortal). Decides from real data whether PumpPortal ever beats Helius.
  const firstArrival=new Map(), race={pumpportalFirst:0,heliusFirst:0,leads:[]};
  const noteArrival=(sig,source,at)=>{
    if(source!=='ws' && source!=='pumpportal') return;
    const a=firstArrival.get(sig);
    if(!a) { firstArrival.set(sig,{source,at}); if(firstArrival.size>2000) firstArrival.delete(firstArrival.keys().next().value); return; }
    if(a.source===source || a.done) return;
    a.done=true; if(a.source==='pumpportal') race.pumpportalFirst++; else race.heliusFirst++;
    race.leads.push(a.source==='pumpportal' ? at-a.at : a.at-at); if(race.leads.length>200) race.leads.shift(); // > 0: PumpPortal earlier
    const sorted=[...race.leads].sort((x,y)=>x-y);
    status.feedRace={pumpportalFirst:race.pumpportalFirst,heliusFirst:race.heliusFirst,samples:race.leads.length,medianPumpPortalLeadMs:sorted[sorted.length>>1]};
  };
  // PUMPPORTAL BUILDER CHECK (once per run, while ON): PumpPortal's own builder is the fallback for coins the
  // bot can't build itself (PumpSwap coins). It is asked for a sample 0.01 SOL buy of a coin Decu just bought,
  // never signed or sent, to record what it puts in a trade (its 0.5% fee, any transfer) and whether the
  // safety rules accept it: known before live money ever depends on it.
  const ppCheck={tries:0,busy:false,result:null};
  const checkPumpPortalBuilder=mint=>{
    if(demo || !k.checkPumpPortalBuild || ppCheck.busy || ppCheck.tries>=3 || ppCheck.result?.ok!=null || powerOff()) return;
    ppCheck.busy=true; ppCheck.tries++;
    const wallet=c.mode==='live' ? k.kp.publicKey : (k.config.phantomWalletAddress || sellUser);
    k.checkPumpPortalBuild(mint,wallet).then(r=>{ ppCheck.result={...r,mint,at:new Date().toISOString()}; engine.event('pumpportal-builder-check',{mint,accepted:r.ok,verdict:r.verdict,instructions:r.instructions}); })
      .catch(e=>{ ppCheck.result={ok:null,error:String(e?.message||e).slice(0,200),at:new Date().toISOString()}; })
      .finally(()=>{ ppCheck.busy=false; });
  };
  const afterHisBuy=mint=>{ if(ppCheck.result?.ok==null && !ppCheck.busy && k.checkPumpPortalBuild) setTimeout(()=>{ if(!stopped) checkPumpPortalBuilder(mint); },number('PP_BUILDER_CHECK_DELAY_MS',5000)).unref?.(); };
  const onSignature=async(sig,source='poll',logs,slot,pp=null)=>{
    const seenAt=Date.now(), seenSlot=k.stream?.slot?.() ?? null;
    let fastBuyOnly=false;
    noteArrival(sig,source,seenAt);
    // Which provider saw each leader transaction first. Solscan arriving first means both Helius
    // paths (websocket and polling) missed it: count it and alert, then process it normally.
    if(!delivered.has(sig)) {
      delivered.add(sig); if(delivered.size>20000) delivered.delete(delivered.values().next().value);
      status.firstSeen[source]=(status.firstSeen[source]||0)+1;
      // A restart replays Solscan's last few minutes before Helius has caught up: not a gap.
      if(source==='solscan' && Date.now()-runtimeStart>number('GAP_GRACE_SEC',90)*1000) gapSigs.add(sig);
    }
    // FAST PATH: his pump.fun trade decoded straight from the websocket logs (processed commitment),
    // before the transaction is confirmed or downloaded. The full path below still runs and is deduplicated.
    // his full trade context (local builder) and the coin's dev (holder rule): kept even when PumpPortal's
    // feed already started the buy; never blocks the buy
    if(source==='ws' && Array.isArray(logs) && k.b58encode) try { const ctx=buyContextFromLogs(logs,k.config.leader,k.b58encode); if(ctx) { remember(buyCtx,ctx.mint,ctx); if(ctx.creator) remember(creators,ctx.mint,ctx.creator); } } catch {}
    if(source==='ws' && k.config.fastPath!==false && k.leaderPumpBuys && Array.isArray(logs) && !fastDone.has(sig)) {
      fastDone.add(sig); if(fastDone.size>5000) fastDone.delete(fastDone.values().next().value);
      try {
        const buys=k.leaderPumpBuys(logs,k.config.leader);
        // a buy the fast path already handled: its full transaction is only needed later (records, gaps)
        fastBuyOnly=buys.length>0 && !(k.leaderPumpSells?.(logs,k.config.leader)?.length);
        for(const ev of buys) {
          const s={sig,time:ev.timestamp||Date.now()/1000,side:'buy',mint:ev.mint,sol:ev.solAmount/1e9,raw:String(ev.tokenAmount),pump:true,decimals:6,fast:true,vSol:ev.vSol??null,vTok:ev.vTok??null};
          const tp=stampSig(sig,ev.mint,'seenAt',seenAt); if(seenSlot!=null) stampSig(sig,ev.mint,'seenSlot',seenSlot); stampSig(sig,ev.mint,'hisTime',ev.timestamp); if(Number.isInteger(slot)) stampSig(sig,ev.mint,'hisSlot',slot); stampSig(sig,ev.mint,'decodedAt'); tp.source??='websocket (fast path)';
          s.usd=s.sol*(solUsd() ?? await k.getSolUsd()); recordLeaderBuy(s); remember(mintDecimals,s.mint,6); status.fastSignals=(status.fastSignals||0)+1;
          duel?.onLeaderBuy({...s},{source:'ws',seenAt,seenSlot,hisSlot:slot,trade:buyCtx.get(s.mint)});
          await engine.ingest(s); afterHisBuy(s.mint);
        }
        if(duel && k.leaderPumpSells) for(const ev of k.leaderPumpSells(logs,k.config.leader)) duel.onLeaderSell({sig,side:'sell',mint:ev.mint,sol:ev.solAmount/1e9},{source:'ws'});
        // His SELL is only acted on once it is confirmed on-chain (full path below, ~0.4 s later), so an
        // unconfirmed or failed sell of his can never make the bot sell. FAST_PATH_SELLS=true restores the old way.
        if(sellAll && fastSells && k.leaderPumpSells) for(const ev of k.leaderPumpSells(logs,k.config.leader)) {
          const s={sig,time:ev.timestamp||Date.now()/1000,side:'sell',mint:ev.mint,sol:ev.solAmount/1e9,soldRaw:'1',beforeRaw:'1',decimals:mintDecimals.get(ev.mint)??6,fast:true};
          study?.leaderSell(s.mint,s); await engine.ingest(s);
        }
      } catch(e) { engine.event('error',{leaderSignature:sig,message:'fast path: '+e.message}); }
    }
    // FAST PATH 2: PumpPortal's feed delivered his trade first. A bonding-curve BUY is acted on at once from
    // its numbers (the full path below still runs and is deduplicated). The local builder gets the coin's
    // details from Helius' trade event if it arrives meanwhile, else from one read of the chain. His SELLS
    // still wait for the confirmed transaction, and a PumpSwap buy for the full path, as before.
    if(source==='pumpportal' && pp?.side==='sell' && pp.mint) duel?.onLeaderSell({sig,side:'sell',mint:pp.mint,sol:pp.sol},{source:'pumpportal'});
    if(source==='pumpportal' && pp && k.config.fastPath!==false && !fastDone.has(sig)) {
      fastDone.add(sig); if(fastDone.size>5000) fastDone.delete(fastDone.values().next().value);
      if(pp.side==='buy') fastBuyOnly=true;
      if(pp.side==='buy' && pp.pool==='pump') try {
        const s={sig,time:Date.now()/1000,side:'buy',mint:pp.mint,sol:pp.sol,raw:String(pp.raw),pump:true,decimals:6,fast:true,via:'pumpportal',vSol:pp.vSol??null,vTok:pp.vTok??null};
        const tp=stampSig(sig,pp.mint,'seenAt',seenAt); if(seenSlot!=null) stampSig(sig,pp.mint,'seenSlot',seenSlot); stampSig(sig,pp.mint,'decodedAt'); tp.source??='PumpPortal feed (fast path)';
        s.usd=s.sol*(solUsd() ?? await k.getSolUsd()); recordLeaderBuy(s); remember(mintDecimals,s.mint,6); status.fastSignals=(status.fastSignals||0)+1; status.pumpportalFast=(status.pumpportalFast||0)+1;
        duel?.onLeaderBuy({...s},{source:'pumpportal',seenAt,seenSlot});
        await engine.ingest(s); afterHisBuy(s.mint);
      } catch(e) { engine.event('error',{leaderSignature:sig,message:'PumpPortal fast path: '+e.message}); }
    }
    if(completed.has(sig)||inFlight.has(sig)) return;
    inFlight.add(sig);
    const arbShaped=source==='ws' && (k.venuesOf?.(logs)?.length||0)>1;
    try {
      // Decu's buy was already acted on from the websocket: fetch the full transaction once it can exist
      // (confirmed, ~0.5 s later) instead of retrying for it while the bot's own buy uses the connection.
      if(fastBuyOnly && fullPathDelayMs>0) await new Promise(r=>setTimeout(r,fullPathDelayMs));
      if(arbShaped) { status.arb.seen++; await arbSlot(); }
      let tx; try { tx=await k.getTransaction(sig); } finally { if(arbShaped) arbFree(); }
      if(!tx) throw new Error('transaction not available yet; will retry');
      // LaunchLab / bonk.fun / any non-pump.fun coin: ignored completely (no copy, no study, no alert).
      const venue=k.venueOf?k.venueOf(tx.meta?.logMessages||[]):'?', pumpVenue=['pump.fun','PumpSwap'].includes(venue);
      const all=normalize(tx,k.config.leader,k.detectBuy,k.detectSell), signals=all.filter(s=>!(c.pumpOnly && (s.side==='buy'?!s.pump:!pumpVenue && !engine.d.positions[s.mint])));
      if(signals.length<all.length) status.ignoredVenue=(status.ignoredVenue||0)+1;
      if(duel) for(const x of all) if(x.side==='sell') duel.onLeaderSell({...x},{source});
      if(k.b58encode && tx.meta?.logMessages && signals.some(s=>s.side==='buy')) try { const ctx=buyContextFromLogs(tx.meta.logMessages,k.config.leader,k.b58encode); if(ctx) { if(!buyCtx.has(ctx.mint)) remember(buyCtx,ctx.mint,ctx); if(ctx.creator && !creators.has(ctx.mint)) remember(creators,ctx.mint,ctx.creator); } } catch {}
      if(!all.length) {
        const u=classifyUnsupported(tx,k.config.leader);
        if(u) {status.unsupported++;engine.event('unsupported',{leaderSignature:sig,mint:u.mint,kind:u.kind,reason:u.kind==='token-swap'?'token-to-token swap':'paid or received PUMP tokens instead of SOL; bot trades with SOL only'});}
        else {
          // Most transactions touching his address are other people's (bots, spam): ~5 a second on
          // 2026-10-07. Count those instead of writing an event each (that filled the disk and log).
          const me=(tx.transaction?.message?.accountKeys||[]).find(x=>(typeof x==='string'?x:x.pubkey)===k.config.leader);
          if(me && typeof me==='object' && !me.signer) status.otherWallets++;
          else engine.event('ignored',{leaderSignature:sig,reason:'no supported SOL trade detected'});
        }
      }
      for(const s of signals) {
        if(Number.isInteger(s.decimals)) remember(mintDecimals,s.mint,s.decimals);
        if(s.side==='buy') { s.usd=s.sol*(solUsd() ?? await k.getSolUsd()); recordLeaderBuy(s); duel?.onLeaderBuy({...s},{source,seenAt,seenSlot,hisSlot:tx.slot,gross:true,trade:buyCtx.get(s.mint)}); const tp=stampSig(sig,s.mint,'seenAt',seenAt); if(seenSlot!=null) stampSig(sig,s.mint,'seenSlot',seenSlot); stampSig(sig,s.mint,'hisTime',tx.blockTime); if(Number.isInteger(tx.slot)) stampSig(sig,s.mint,'hisSlot',tx.slot); stampSig(sig,s.mint,'decodedAt'); tp.source??=source==='ws'?'websocket':source; }
        else { study?.leaderSell(s.mint,s); if(sellAll) { s.soldRaw='1'; s.beforeRaw='1'; } }
        await engine.ingest(s);
      }
      // A non-pump.fun trade (LaunchLab / bonk.fun / Raydium / Meteora...) never makes a gap alert.
      if(gapSigs.delete(sig)) { if(signals.length || !c.pumpOnly || (all.length===0 && ['pump.fun','PumpSwap','FLASHX router','other','?'].includes(venue))) reportGap(sig,tx,signals); else status.ignoredVenue=(status.ignoredVenue||0)+(signals.length<all.length?0:1); }
      completed.add(sig); status.lastSignal=new Date().toISOString();
      if(completed.size>10000) completed.delete(completed.values().next().value);
    } catch(e) {
      // Under rate limits this can fire several times a second: keep the count, write at most one event per 30 s.
      status.errors++; status.lastError=e.message.slice(0,200);
      if(Date.now()-lastErrorEventAt>30_000) {lastErrorEventAt=Date.now();engine.event('error',{leaderSignature:sig,message:e.message+(hiddenErrors?` (+${hiddenErrors} similar errors not listed)`:'')});hiddenErrors=0;}
      else hiddenErrors++;
    }
    finally {inFlight.delete(sig);}
  };
  // POWER (dashboard ON / OFF): OFF stops everything that uses Helius or Solscan credits: Decu's
  // websocket + backup poll, the Solscan watcher, the push stream, SOL price / fee / balance refreshes and
  // price checks of held coins. The dashboard stays up. Saved, so it survives restarts. BOT_POWER on the
  // server (on / off) wins once when it is changed; after that the button decides.
  let stopWatcher=()=>{}, stopSolscan=()=>{}, dataRunning=false, ppFeed=null;
  const powerOff=()=>!!engine.d.dataOff;
  // PumpPortal's live trade feed of his wallet (second way to see his trades; the bot only reads it)
  const onPumpPortalTrade=t=>{
    if(t.trader && t.trader!==k.config.leader) return; // the subscription is his wallet only
    onSignature(t.sig,'pumpportal',null,null,t).catch(e=>engine.event('error',{leaderSignature:t.sig,message:'PumpPortal: '+e.message}));
  };
  const pumpPortalStatus=()=>ppFeed ? {on:true,...ppFeed.status()} : {on:false,note:!k.startPumpPortalWatcher?'not set up (no PUMPPORTAL_API_KEY, or PUMPPORTAL_FEED=false): Helius only':powerOff()?'off (power off)':'off'};
  const startData=()=>{
    if(demo || dataRunning) return; dataRunning=true;
    k.power?.on(); duel?.power(true);
    stopWatcher=k.startWatcher(onSignature,{log:message=>engine.event('connection',{message}),status});
    stopSolscan=!k.startSolscanWatcher?()=>{}:k.startSolscanWatcher(onSignature,{log:message=>engine.event('connection',{message}),status,schedule:solscanSchedule});
    status.solscan = k.startSolscanWatcher ? {ok:null,note:'starting'} : {ok:false,note:'SOLSCAN_API_KEY not set: Helius only'};
    ppFeed=k.startPumpPortalWatcher ? k.startPumpPortalWatcher(onPumpPortalTrade,{log:message=>engine.event('connection',{message})}) : null;
    if(local && !local.blockhash) local.blockhash=startBlockhashCache(k.rpc,{log:m=>status.lastError=m});
    for(const [mint,p] of Object.entries(engine.d.positions)) if(BigInt(p.raw||'0')>0n) scheduleMaxHold(mint); // price checks again
  };
  const stopData=()=>{
    if(demo) return; dataRunning=false;
    stopWatcher(); stopSolscan(); stopWatcher=stopSolscan=()=>{}; ppFeed?.stop(); ppFeed=null;
    k.power?.off(); duel?.power(false);
    local?.blockhash?.stop(); if(local) local.blockhash=null;
    for(const m of monitors.values()) { try{ m.unwatch?.(); }catch{} } monitors.clear(); // no price checks while off
    status.websocket='off (power off)'; status.solscan={ok:null,note:'off (power off)'};
  };
  const openNow=()=>Object.values(engine.d.positions).filter(p=>BigInt(p.raw||'0')>0n).length+Object.keys(engine.d.jobs).length;
  // SOLSCAN SCHEDULE (100 CU per request; the plan has 20M CU a month). Solscan only adds something when
  // Helius misses a trade, and a buy it finds is already 5-30 s old (too expensive to copy). What matters
  // is a missed SELL of a coin the bot holds. So: every SOLSCAN_IDLE_SEC (600) while Helius is healthy and
  // nothing is held, SOLSCAN_HOLDING_SEC (30) while coins are held or trades are in flight,
  // SOLSCAN_DOWN_SEC (15) while the Helius websocket is down; nothing when off or the daily budget is used.
  const solscanSchedule=()=>{
    if(powerOff()) return {ms:Infinity,mode:'off (power off)'};
    const u=k.solscanUsage?.(); if(u && u.left<=0) return {ms:Infinity,mode:`daily budget used (${u.requests}/${u.budget}): paused until 00:00 UTC`};
    // VERY ACTIVE while ON (5 s while holding or with Helius down, 60 s otherwise), within the daily budget: once
    // the requests left only cover the SOL price checks still due plus one look every SOLSCAN_FLOOR_SEC (120)
    // until 00:00 UTC, it slows to that pace, so it never goes blind before the day ends
    const plan=status.websocket!=='subscribed' ? {ms:number('SOLSCAN_DOWN_SEC',5)*1000,mode:'Helius websocket down: Solscan watching'}
      : openNow()>0 ? {ms:number('SOLSCAN_HOLDING_SEC',5)*1000,mode:'coins held: watching for a missed sell'}
      : {ms:number('SOLSCAN_IDLE_SEC',60)*1000,mode:'watching Decu (second set of eyes)'};
    if(u && u.budget) {
      const now=new Date(), msLeft=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+1)-now.getTime();
      const priceDue=Math.ceil(msLeft/(number('SOL_PRICE_REFRESH_SEC',120)*1000)), floorMs=number('SOLSCAN_FLOOR_SEC',120)*1000;
      const spare=u.left-priceDue;
      if(spare<=Math.ceil(msLeft/floorMs)) { const paced=spare>0?Math.max(plan.ms,Math.ceil(msLeft/spare)):Infinity; return {ms:paced,mode:plan.mode+` (budget low: ${u.left} left today, slowed to last until 00:00 UTC)`}; }
    }
    return plan;
  };
  /** on: true / false. Refused in LIVE while coins are held or trades are in flight (their stop-loss and
   *  confirmation need data) unless force. Returns the problem, or null when done. */
  const setPower=(on,{force=false,by='dashboard'}={})=>{
    if(!on && c.mode==='live' && openNow()>0 && !force) return `${openNow()} open position(s) or trade(s) in flight: turning off would stop their stop-loss. Sell them first, or turn off anyway.`;
    engine.d.dataOff=!on;
    if(on) startData(); else stopData();
    engine.event(on?'power-on':'power-off',{by,open:openNow()});
    return null;
  };
  if(!demo) {
    const envPower=val('BOT_POWER','').toLowerCase();
    if(['on','off'].includes(envPower) && engine.d.powerEnv!==envPower) { engine.d.powerEnv=envPower; engine.d.dataOff=envPower==='off'; engine.save(); }
    if(powerOff()) { stopData(); engine.event('power-off',{by:'saved setting at startup',open:openNow()}); } else startData();
    // PAPER_BALANCE_SOL on the server wins once when it is changed: the paper wallet is set to it, so paper starts from
    // the money live would have. After that paper trades move it like a real wallet (with PAPER_UNLIMITED=false they
    // also limit it: no money, no buy).
    const pb=val('PAPER_BALANCE_SOL','');
    if(c.mode==='paper' && Number(pb)>0 && engine.d.paperBalanceEnv!==pb) { const was=engine.d.paperBalance; engine.d.paperBalanceEnv=pb; engine.d.paperBalance=Number(pb); engine.event('paper-balance',{sol:Number(pb),was:Number.isFinite(was)?Math.round(was*1e6)/1e6:null,by:'PAPER_BALANCE_SOL changed'}); engine.save(); }
  }
  const timer=setInterval(()=>engine.recover().catch(e=>engine.event('error',{message:e.message})),5000);
  // WATCHDOG: alert when Helius (websocket) or Solscan stays down, and when it recovers;
  // plus a "healthy" check-in every HEALTH_ALERT_HOURS (12). Respects the alerts on/off switch.
  const startedAt=Date.now(); let wsDownSince=null, wsAlerted=false, scDownSince=null, scAlerted=false, lastHealth=Date.now();
  const say=a=>{ if(!demo && k.notify && !engine.d.alertsOff) Promise.resolve(k.notify(a)).catch(()=>{}); };
  const tag=c.mode==='live'?'':'[PAPER] ';
  const watchdog=demo?null:setInterval(()=>{
    const now=Date.now();
    if(powerOff()) { wsDownSince=scDownSince=null; return; } // switched off on purpose: nothing to report
    if(status.websocket!=='subscribed') { wsDownSince??=now; if(!wsAlerted && now-wsDownSince>120_000) { wsAlerted=true; say({title:`${tag}Helius connection DOWN`,body:`Websocket "${status.websocket}" for ${Math.round((now-wsDownSince)/60000)} min. Solscan backup still watching. Check your Helius key and plan.`,priority:4,tags:['warning']}); } }
    else { if(wsAlerted) say({title:`${tag}Helius connection back`,body:'Websocket subscribed again.',priority:2,tags:['white_check_mark']}); wsDownSince=null; wsAlerted=false; }
    if(status.solscan?.ok===false) { scDownSince??=now; if(!scAlerted && now-scDownSince>300_000) { scAlerted=true; say({title:`${tag}Solscan backup DOWN`,body:`${status.solscan.error||'no answer'} for 5+ min. Helius still watching; no gap detection meanwhile.`,priority:3,tags:['warning']}); } }
    else if(status.solscan?.ok) { if(scAlerted) say({title:`${tag}Solscan backup back`,body:'Polling again.',priority:2,tags:['white_check_mark']}); scDownSince=null; scAlerted=false; }
    if(now-lastHealth>number('HEALTH_ALERT_HOURS',12)*3600_000) {
      lastHealth=now; const sm=study?.summary();
      say({title:`${tag}Bot healthy · up ${Math.round((now-startedAt)/3600_000)} h`,body:[`Helius: ${status.websocket} · fast signals ${status.fastSignals||0} · errors ${status.errors}`,`Solscan: ${status.solscan?.ok?'OK':status.solscan?.ok===false?'failing':'off'} · gaps caught ${status.gaps}`,sm?.trades?`Study: ${sm.trades} trades, FCAT ${sm.fcat.pnlSol>=0?'+':''}${sm.fcat.pnlSol.toFixed(4)} SOL (${sm.fcat.wins}/${sm.fcat.trades} wins)`:'Study: no trades yet'].join('\n'),priority:1,tags:['heartbeat']});
    }
  },30_000);
  watchdog?.unref?.();
  const pruneTimer=setInterval(()=>engine.lock(()=>{if(engine.prune())engine.save();}).catch(()=>{}),600_000);
  const balanceTimer=c.mode==='live'?setInterval(()=>powerOff()?null:k.getBalanceSol(k.kp.publicKey).then(b=>{status.balance=b;cachedBalance={sol:b,at:Date.now()};}).catch(e=>engine.event('error',{message:e.message})),10000):null;
  let demonstration;
  if(demo) {
    status.websocket='synthetic demo (no chain connection)';
    let n=engine.d.demoCounter || 0;
    demonstration=setInterval(async()=>{
      engine.d.demoCounter=++n;engine.save();const mint='DEMO-'+Math.ceil(n/3),base={mint,pump:true,time:Date.now()/1000,decimals:6};
      if(n%3===1) await engine.ingest({...base,sig:'demo-'+n,side:'buy',sol:2,leaderBalanceSol:100,usd:300});
      else await engine.ingest({...base,sig:'demo-'+n,side:'sell',soldRaw:n%3===2?'250000':'750000',beforeRaw:n%3===2?'1000000':'750000'});
    },1500);
  }
  // Coins held now, with the live value the price monitor last saw (pnl: fees in, as the stop-loss sees it).
  const heldNow=()=>Object.entries(engine.d.positions).filter(([,p])=>BigInt(p.raw||'0')>0n).map(([mint,p])=>{ const m=monitors.get(mint), j=engine.d.jobs[mint];
    return {mint,symbol:study?.records?.findLast?.(r=>r.mint===mint)?.symbol||null,raw:p.raw,costSol:p.costSol,realizedSol:p.realizedSol||0,boughtAt:p.boughtAt||null,
      pnl:Number.isFinite(m?.last)?m.last:null,peak:Number.isFinite(m?.peak)?m.peak:null,valueSol:Number.isFinite(m?.value)?m.value:null,pricedAt:m?.lastAt||null,selling:j?.side==='sell'||!!exits?.has(mint),rule:exits?.get(mint)?.rule||null}; });
  // READINESS: is the bot fit to trade right now? /ready (yes/no for an outside monitor), /api/ready and the
  // dashboard (every check), and one phone alert when it stays not-ready for READY_ALERT_SEC (120). /health stays a
  // plain "the process runs" check for Render: restarting on stale data would leave held coins unwatched while the
  // bot starts again, so readiness only reports. Blocking checks make it not ready; warnings are shown beside them.
  const readiness=()=>{
    const now=Date.now(), checks=[], off=!!engine.d.dataOff;
    const add=(name,ok,detail,warn=false)=>checks.push({name,ok:!!ok,warn,detail});
    add('Bot power',!off,off?'OFF: Decu is not being watched':'on');
    if(!demo && !off) {
      const ws=status.websocket==='subscribed', pollAge=status.lastPoll?Math.round((now-Date.parse(status.lastPoll))/1000):null;
      if(ws) add("Decu's trades feed",true,'Helius websocket subscribed');
      else add("Decu's trades feed",pollAge!=null&&pollAge<=60,`websocket ${status.websocket||'?'}${pollAge!=null?` · backup poll ${pollAge} s ago`:' · no backup poll yet'}`, pollAge!=null&&pollAge<=60);
    }
    const held=heldNow(), staleMs=number('READY_PRICE_STALE_SEC',30)*1000, blind=held.filter(h=>!h.pricedAt||now-h.pricedAt>staleMs);
    add('Open coins priced',!blind.length,blind.length?`no price for ${blind.map(h=>h.symbol?'$'+h.symbol:h.mint.slice(0,6)+'…').join(', ')} for ${staleMs/1000}+ s: its stop-loss is blind`:held.length?`${held.length} held, all priced`:'no coins held');
    // while OFF the feed is stopped on purpose, so the stale-data gate says nothing new: only "Bot power" counts
    const gate=off?null:c.gate?.(); if(!off) add('New buys allowed',!gate,gate||'yes');
    if(engine.d.paused) add('Buying',false,'paused: no new buys (Emergency stop or both styles off); coins held keep their exit rules',true);
    const rh=k.rpcHealth?.(); if(rh) add('Helius (last minute)',!(rh.refused>=10||rh.timedOut>=5),`${rh.calls} calls · ${rh.refused} refused (too many requests) · ${rh.timedOut} timed out`,true);
    const nh=k.ntfyHealth?.();
    if(nh) add('Phone alerts',nh.topic&&nh.failsInRow<3,!nh.topic?'NTFY_TOPIC not set: no phone alerts':nh.failsInRow?`${nh.failsInRow} failed in a row: ${nh.lastError}`:nh.lastOkAt?`last delivered ${Math.max(0,Math.round((now-nh.lastOkAt)/60000))} min ago${nh.token?'':' · no NTFY_TOKEN (shared daily limit)'}`:'none sent yet',true);
    try { fs.accessSync(path.dirname(engineFile),fs.constants.W_OK); add('Disk writable',true,path.dirname(engineFile)); } catch(e) { add('Disk writable',false,`${path.dirname(engineFile)}: ${e.code||e.message}`); }
    if(c.mode==='live') { const need=c.buySol*(1+c.slippage/100)+c.feeBudget+c.reserve, bal=status.balance; add('Wallet balance',Number.isFinite(bal)&&bal>=need,Number.isFinite(bal)?`${bal.toFixed(4)} SOL (one buy needs ${need.toFixed(4)})`:'not read yet'); }
    const blocking=checks.filter(x=>!x.ok&&!x.warn).map(x=>x.name), warnings=checks.filter(x=>!x.ok&&x.warn).map(x=>x.name);
    return {ready:!blocking.length,mode:c.mode,at:new Date(now).toISOString(),blocking,warnings,checks};
  };
  let notReadySince=null, readyAlerted=false;
  const readyTimer=demo?null:setInterval(()=>{
    if(stopped) return;
    const r=readiness(), tag=c.mode==='live'?'':'[PAPER] ';
    // Power OFF with no coin held is the owner's choice (the "Bot OFF" alert already said so): /ready still answers
    // 503, but nobody is paged for it. OFF with a coin held is paged: that coin's stop-loss is blind.
    const chosenOff=r.blocking.length===1 && r.blocking[0]==='Bot power';
    if(r.ready || chosenOff) { if(readyAlerted && r.ready) { engine.event('ready',{message:'ready to trade again'}); if(k.notify&&!engine.d.alertsOff) Promise.resolve(k.notify({title:`${tag}Bot ready to trade again`,body:'Every readiness check passes.',priority:3,tags:['white_check_mark']})).catch(()=>{}); } notReadySince=null; readyAlerted=false; }
    else { notReadySince??=Date.now(); if(!readyAlerted && Date.now()-notReadySince>=number('READY_ALERT_SEC',120)*1000) { readyAlerted=true; engine.event('not-ready',{message:`not ready to trade: ${r.blocking.join(', ')}`}); if(k.notify&&!engine.d.alertsOff) Promise.resolve(k.notify({title:`${tag}Bot NOT READY to trade`,body:r.checks.filter(x=>!x.ok).map(x=>`${x.warn?'⚠':'✕'} ${x.name}: ${x.detail}`).join('\n'),priority:4,tags:['warning']})).catch(()=>{}); } }
  },number('READY_CHECK_MS',15000)); readyTimer?.unref?.();
  const balanceCache=new Map();
  // Ultron voice calls (SignalWire or Twilio): off until all settings are present; only the owner's own phone, rate-limited
  const voiceCfg=voiceConfig(), voiceCaller=demo?null:createVoiceCaller({cfg:voiceCfg,ringSec:Math.min(120,Math.max(15,number('ULTRON_RING_SEC',60)))}), voiceDir=val('VOICE_DIR','')||path.join(path.dirname(fileURLToPath(import.meta.url)),'voice');
  // ULTRON, the talking agent (ultron.mjs): reads the bot, never changes it. Off until ANTHROPIC_API_KEY is set.
  let ultronCallBack=null; // a "call me back in N minutes" order
  const ultronSettings=()=>cleanSettings(engine.d.ultron||{}), ultronKey=hookKey(token||val('ANTHROPIC_API_KEY','')), bigWinState={};
  // THE CALL LOG (calllog.mjs): every step of every call, to Render's log ([ultron] lines), a file next to the engine
  // state and the dashboard. Keys, tokens and Ultron's secret address are scrubbed; phone numbers are masked.
  const callLog=createCallLog({file:demo&&!process.env.ULTRON_LOG_FILE?null:val('ULTRON_LOG_FILE',path.join(path.dirname(engineFile),'ultron-calls.jsonl')),
    print:val('ULTRON_LOG_STDOUT','true')==='false'?()=>{}:(line)=>console.log(line),
    redact:(x)=>{ for(const secret of [...secrets,ultronKey,val('ULTRON_PASSPHRASE','')].filter(Boolean)) x=x.split(secret).join('[REDACTED]'); return maskPhones(k.redact(x)); }});
  const callTrace=(e)=>callLog.add(e);
  // ULTRON'S MEMORY (memory.mjs): the owner's notes and reminders, saved with the engine state (survive restarts)
  const ultronMemory=createMemory({load:()=>engine.d.ultronMemory||[],save:(notes)=>{ engine.d.ultronMemory=notes; engine.saveSoon(); }});
  const pctOf=(x)=>Number.isFinite(x)?Math.round(x*1000)/10:null, sym=(m)=>study?.records?.findLast?.(r=>r.mint===m)?.symbol||null;
  const ultron=demo?null:createUltron({memory:ultronMemory,dailyUsd:number('ULTRON_DAILY_USD',1),apiKey:/^REPLACE-/i.test(val('ANTHROPIC_API_KEY',''))?'':val('ANTHROPIC_API_KEY',''),model:val('ULTRON_MODEL','claude-sonnet-5-5'),effort:val('ULTRON_EFFORT','low'),thinkingLog:val('ULTRON_THINKING_LOG','true')!=='false',timezone:c.timezone||'UTC',rate:number('ULTRON_RATE',96),unlockPhrase:val('ULTRON_UNLOCK_PHRASE','Zombie GMT Master Two.'),pitch:number('ULTRON_PITCH',-8),tract:number('ULTRON_TRACT',8),
    log:(m)=>engine.event('connection',{message:m}),trace:callTrace,
    // ORDERS by phone: trading orders in paper mode only (ULTRON_LIVE_ACTIONS=true allows live), after the spoken
    // password (ULTRON_PASSPHRASE); without a password, only on calls Ultron places (ULTRON_INBOUND_ACTIONS=true allows calls to him)
    policy:()=>({mode:c.mode,liveActions:val('ULTRON_LIVE_ACTIONS','false')==='true',inboundActions:val('ULTRON_INBOUND_ACTIONS','false')==='true',passphrase:val('ULTRON_PASSPHRASE','')}),
    actions:{
      'pause-buys':()=>{ engine.style('off'); engine.event('ultron-order',{message:'Ultron (phone): new buys paused'}); engine.save(); return 'Done, sir. New buys are paused. Coins we hold keep their exit rules.'; },
      'resume-buys':()=>{ engine.style('auto'); engine.event('ultron-order',{message:'Ultron (phone): trading resumed, auto buy and auto sell'}); engine.save(); return 'Done, sir. We are trading again, with auto buy and auto sell.'; },
      'manual-sells':()=>{ engine.style('manual'); engine.event('ultron-order',{message:'Ultron (phone): auto buy, manual sells'}); engine.save(); return 'Done, sir. Auto buy, and you sell.'; },
      'emergency':()=>{ engine.style('off'); engine.event('emergency-stop',{message:'emergency stop from Ultron (phone): no new buys'}); engine.save(); return 'Emergency stop made, sir. No new buys.'; },
      'sell-all':()=>{ engine.style('off'); const held=Object.entries(engine.d.positions).filter(([,p])=>BigInt(p.raw||'0')>0n);
        for(const [mint,p] of held) exitNow(mint,p,'sell-all',null);
        engine.event('emergency-stop',{message:`sell everything from Ultron (phone): ${held.length} position(s)`}); engine.save();
        return held.length?`Selling ${held.length} coin${held.length===1?'':'s'} now, sir, and new buys are stopped.`:'We hold no coins, sir. New buys are stopped.'; },
      'sell-coin':({mint,coin})=>{ const p=engine.d.positions[mint];
        if(!p || BigInt(p.raw||'0')<=0n) return 'We no longer hold that coin, sir.';
        if(engine.d.jobs[mint]?.side==='sell' || engine.d.queues[mint]?.some(x=>x.side==='sell')) return `A sell of ${coin} is already on its way, sir.`;
        const m=monitors.get(mint); exitNow(mint,p,'manual-sell',Number.isFinite(m?.last)?m.last:null,null);
        engine.event('ultron-order',{mint,message:`Ultron (phone): sell ${coin}`}); return `Selling ${coin} now, sir.`; },
      'power-off':()=>{ const problem=setPower(false,{by:'ultron'}); return problem?`I could not, sir. ${problem}`:'The bot is powered off, sir. I can still answer, but the data will not move.'; },
      'power-on':()=>{ const problem=setPower(true,{by:'ultron'}); return problem?`I could not, sir. ${problem}`:'The bot is powered on, sir.'; },
      'alerts-off':()=>{ engine.mute(true); engine.save(); return 'Phone alerts are muted, sir.'; },
      'alerts-on':()=>{ engine.mute(false); engine.save(); return 'Phone alerts are back on, sir.'; },
      'big-wins-off':()=>{ engine.d.ultron=cleanSettings(engine.d.ultron||{},{bigWinOn:'0'}); engine.saveSoon?.(); return 'I will not call about big wins, sir.'; },
      'big-wins-on':()=>{ engine.d.ultron=cleanSettings(engine.d.ultron||{},{bigWinOn:'1'}); engine.saveSoon?.(); return `I will call you about big wins again, sir: ${engine.d.ultron.bigWinPct} percent or more.`; },
      'voice':({style})=>{ if(!style) return 'Which voice, sir? Say voice samples, and I will play them for you.'; engine.d.ultron=cleanSettings(engine.d.ultron||{},{style}); engine.saveSoon?.(); return 'Voice changed, sir. You will hear it from my next sentence.'; },
      'send-briefing':async()=>{ await sendMorning({test:true}); return 'The briefing is on its way to your phone, sir.'; },
      'call-back':({minutes})=>{ clearTimeout(ultronCallBack); const due=Date.now()+minutes*60_000;
        ultronCallBack=setTimeout(()=>{ ultronCallBack=null; ultronCall('call back you asked for',null,'You asked me to call you back, sir.').catch(()=>{}); },minutes*60_000); ultronCallBack.unref?.();
        callTrace({call:null,step:'call-back-scheduled',minutes,at:new Date(due).toISOString()});
        return `Very good, sir. I will call you back in ${minutes} minute${minutes===1?'':'s'}. If the bot restarts before then, the call back is lost.`; },
    },
    data:{ // READ-ONLY views of the bot
      overview:()=>{const r=readiness(),sn=engine.snapshot();return {mode:c.mode,paperIsPractice:c.mode==='paper',power:engine.d.dataOff?'off':'on',style:sn.paused?'off':sn.autoCopy?'auto buy + auto sell':'auto buy + manual sell',balanceSol:c.mode==='live'?(status.balance??null):engine.d.paperBalance,pnlTodaySol:sn.pnlToday,coinsHeld:sn.open,maxPositions:sn.maxPositions,readyToTrade:r.ready,blocking:r.blocking,solUsd:solUsd(),timezone:c.timezone,now:new Date().toISOString()};},
      positions:()=>heldNow().map(h=>({mint:h.mint,coin:h.symbol||null,costSol:h.costSol,profitPct:pctOf(h.pnl),peakPct:pctOf(h.peak),valueSol:h.valueSol,boughtAt:h.boughtAt?new Date(h.boughtAt).toISOString():null,selling:h.selling})),
      closed:()=>(engine.d.closedTrades||[]).map(t=>({coin:t.symbol||null,mint:t.mint,pnlSol:t.pnlSol,profitPct:t.costSol>0?Math.round(t.pnlSol/t.costSol*1000)/10:null,costSol:t.costSol,rule:t.rule,closedAt:t.closedAt,closedAtIso:new Date(t.closedAt).toISOString()})),
      brain:()=>{const t=thinking?.status?.();return t?{rank:t.rank,patterns:t.patterns,rules:t.rules,goal:t.goal,mirror:t.mirror,decisions:t.decisions?.slice?.(-5)}:(study?{summary:summaryText(study.summary())}:'The brain is off.');},
      events:()=>engine.d.events.slice(-30).map(e=>({type:e.type,at:e.at?new Date(e.at).toISOString():null,message:String(e.message||'').slice(0,200)})),
      solUsd:()=>solUsd(),
      brainLine:()=>thinking?.rankLine?.()||null,
      price:()=>({solUsd:solUsd(),yesterday:engine.d.morningPush?.solUsd??null}),
      decu:()=>({lastSignalAt:status.lastSignal||null,
        buys:(study?.records||[]).slice(-3).reverse().map(x=>({coin:x.symbol||null,at:Date.parse(x.time),sol:x.hisSol??null,usd:x.hisUsd??null,taken:x.taken!==false&&!x.skipReason,skip:x.skipReason||null})),
        sells:engine.d.events.filter(e=>e.type==='leader-sold').slice(-2).reverse().map(e=>({coin:sym(e.mint)||null,at:e.at}))}),
      goal:()=>{ const g=goal?.summary?.({solUsd:solUsd(),mode:c.mode}); return g?{name:g.name,goalUsd:g.goalUsd,mode:c.mode,paperUsd:g.paper?.usd??null,liveUsd:g.live?.usd??null}:null; },
      credits:()=>k.heliusUsage?.()||null,
      duel:()=>{ if(!duel) return null; const a=duel.api(), one=(t)=>t?{trades:t.summary?.n||0,wins:t.summary?.wins||0,winRate:t.summary?.winRate??null,pnlSol:t.summary?.pnlSol??0,open:(t.open||[]).length}:null;
        return {leader:a.leader,dip:one(a.traders?.dip),fcat:one(a.traders?.fcat)}; },
      tests:()=>{ const t=thinking?.status?.()?.tests; return Array.isArray(t)?t.map(x=>({name:x.name,verdict:x.verdict,supported:!!x.supported,sideOnly:!!x.sideOnly,best:x.best?.label??null,trades:x.trades})):null; },
      briefing:()=>morningFacts(),
    }});
  // ready = Ultron can call: the phone settings are enough. Without ANTHROPIC_API_KEY he runs in free mode (scripted answers, no AI).
  // REMINDERS (memory.mjs): pushed when due; a push that fails is retried at most every 10 minutes, and Ultron reads
  // any reminder still unheard at the start of the next call
  const reminderTried=new Map();
  const reminderTimer=setInterval(()=>{ if(!k.notify) return; const at=Date.now();
    for(const n of ultronMemory.due(at)){ if(at-(reminderTried.get(n.id)||0)<10*60_000) continue; reminderTried.set(n.id,at);
      Promise.resolve(k.notify({title:'Ultron reminder',body:`You asked me to remind you: ${n.text}`,priority:4,tags:['alarm_clock']})).then(r=>{ if(r==='sent'){ ultronMemory.markDelivered([n.id]); reminderTried.delete(n.id); } }).catch(()=>{}); } },number('ULTRON_REMINDER_MS',60_000));
  reminderTimer.unref?.();
  const ultronStatus=()=>({budget:ultron?.budget?.()||null,notes:ultronMemory.size(),reminders:ultronMemory.upcoming().length,ready:!!ultron&&voiceCfg.ready,agent:!!ultron?.ai,mode:ultron?.ai?'ai':'free',phone:voiceCfg.ready,missing:[...voiceCfg.missing],forConversation:ultron?.ai?[]:['ANTHROPIC_API_KEY'],orders:{password:!!val('ULTRON_PASSPHRASE',''),paperOnly:val('ULTRON_LIVE_ACTIONS','false')!=='true',inbound:val('ULTRON_INBOUND_ACTIONS','false')==='true'},settings:ultronSettings(),voices:ULTRON_VOICES,styles:STYLES.map(x=>({id:x.id,label:x.label})),
    inboundUrl:voiceCfg.baseUrl?`${voiceCfg.baseUrl}/voice/agent/in?k=${ultronKey}`:null,last:engine.d.ultronLast||null});
  let agentRejectLogAt=0, agentRejects=0; const testCalls=new Map(); // provider call id -> test call id, for the log
  const ultronCall=async(reason,opener,announce=null,{samples=false}={})=>{ if(!ultron||!voiceCaller||!voiceCfg.ready) { const why='Ultron is not set up: '+ultronStatus().missing.join(', '); callTrace({call:null,step:'call-failed',reason,error:why}); throw new Error(why); }
    const id=ultron.open({reason,opener,announce,samples}), s=ultron.sessions.get(id), t0=Date.now();
    callTrace({call:s.cid,step:'call-requested',reason,to:voiceStatus(voiceCfg).to,from:voiceStatus(voiceCfg).from,provider:voiceCfg.provider,voice:ultronSettings().voice});
    try { const r=await voiceCaller.call({url:`${voiceCfg.baseUrl}/voice/agent/start?k=${ultronKey}&s=${id}`},{statusUrl:`${voiceCfg.baseUrl}/voice/agent/status?k=${ultronKey}&s=${id}`});
      ultron.placed(id,r.sid); callTrace({call:s.cid,sid:r.sid,step:'call-placed',ms:Date.now()-t0,providerStatus:r.status,to:r.to,provider:r.provider,statusReports:r.statusReports});
      engine.d.ultronLast={at:Date.now(),reason,ok:true,status:r.status,call:s.cid}; engine.event('connection',{message:`Ultron is calling ${r.to} (${reason})`}); engine.saveSoon?.(); return r; }
    catch(e) { callTrace({call:s.cid,step:'call-failed',reason,ms:Date.now()-t0,error:String(e.message).slice(0,500)}); ultron.end(s,'the call could not be placed');
      engine.d.ultronLast={at:Date.now(),reason,ok:false,error:String(e.message).slice(0,200),call:s.cid}; engine.event('connection',{message:`Ultron call failed (${reason}): ${String(e.message).slice(0,200)}`}); throw e; } };
  ultronBigWin=(t)=>{ const st=ultronSettings(), pct=t.costSol>0?Math.round(t.pnlSol/t.costSol*100):null;
    if(!st.bigWinOn || !(pct>=st.bigWinPct)) return; // not a big win (or big-win calls are off): nothing to log
    const info={coin:t.symbol||t.mint?.slice(0,6)||null,pnlSol:t.pnlSol,pct,threshold:st.bigWinPct};
    if(!ultron||!voiceCfg.ready) return callTrace({call:null,step:'big-win-skipped',why:'Ultron is not set up: '+ultronStatus().missing.join(', '),...info});
    if(engine.d.alertsOff) return callTrace({call:null,step:'big-win-skipped',why:'phone alerts are off',...info});
    if(!bigWinDue(t,st,bigWinState)) return callTrace({call:null,step:'big-win-skipped',why:`daily limit of ${st.bigWinPerDay} big-win calls reached`,...info});
    callTrace({call:null,step:'big-win',...info});
    ultronCall('big win',`You are calling because of a big win: ${t.symbol||'a coin'} just closed up about ${pct} percent, ${t.pnlSol} SOL${c.mode==='paper'?' (paper, practice money)':''}. Greet him with good morning, afternoon or evening, sir, announce it in one or two dramatic sentences, then ask if he wants more details, sir.`,
      `Big win${c.mode==='paper'?' in paper trading':''}: ${t.symbol||'a coin'} just closed up ${pct} percent, ${t.pnlSol} SOL.`).catch(()=>{}); };
  // your pump.fun profile's trades, READ-ONLY (Solscan history of that public wallet; never trades)
  const pumpProfile=demo?null:createPumpProfile({activities:k.solscanActivities||null,tokenMeta:k.tokenMeta||null,solUsd});
  const profileAddr=()=>engine.d.pumpfunProfile||parseProfile(val('PUMPFUN_PROFILE',''))||null;
  const sendJson=(req,res,obj)=>{ const body=JSON.stringify(obj);
    if(body.length>4096 && /\bgzip\b/.test(req.headers['accept-encoding']||'')) { res.writeHead(200,{'Content-Type':'application/json','Content-Encoding':'gzip','Vary':'Accept-Encoding'}); return res.end(zlib.gzipSync(body)); }
    res.writeHead(200,{'Content-Type':'application/json'}); return res.end(body); };
  const port=number('PORT',3000),host=val('DASHBOARD_HOST','127.0.0.1');
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store'); res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"); // data: = wallet icons (Solflare, Phantom...)
    const url=new URL(req.url,'http://localhost');
    const authorized=()=> {const supplied=(req.headers.authorization||'').replace(/^Bearer /,'');return token && Buffer.byteLength(supplied)===Buffer.byteLength(token) && crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(token));};
    if((req.method==='GET'||req.method==='POST') && /^\/voice\/[a-z0-9-]+\.xml$/.test(url.pathname)) { // public: the call script SignalWire fetches; it only plays the audio below
      const name=path.basename(url.pathname,'.xml'), f=path.join(voiceDir,name+'.mp3');
      if(!fs.existsSync(f)) { res.writeHead(404,{'Content-Type':'text/plain'}); return res.end('not found'); }
      callTrace({call:testCalls.get(url.searchParams.get('CallSid'))||'test',sid:url.searchParams.get('CallSid'),step:'script-fetched',file:name,...providerFields(Object.fromEntries(url.searchParams))});
      res.writeHead(200,{'Content-Type':'text/xml','Cache-Control':'no-store'}); return res.end(voiceXml(voiceCfg.baseUrl,name));
    }
    if(req.method==='GET' && /^\/voice\/[a-z0-9-]+\.mp3$/.test(url.pathname)) { // public so Twilio can fetch it; robot-voice audio only
      const f=path.join(voiceDir,path.basename(url.pathname));
      try { const b=fs.readFileSync(f); res.writeHead(200,{'Content-Type':'audio/mpeg','Content-Length':b.length}); return res.end(b); } catch { res.writeHead(404); return res.end('Not found'); }
    }
    // ULTRON call scripts: public so the phone provider can reach them, but only with the secret key in the address
    const agentRoute=url.pathname.match(/^\/voice\/agent\/(start|in|turn|wait|status)$/);
    if(agentRoute && (req.method==='POST'||req.method==='GET')) {
      const okKey=Buffer.from(String(url.searchParams.get('k')||'')), want=Buffer.from(ultronKey);
      if(!ultron || okKey.length!==want.length || !crypto.timingSafeEqual(okKey,want)) {
        if(Date.now()-agentRejectLogAt>60_000) { agentRejectLogAt=Date.now(); callTrace({call:null,step:'webhook-rejected',route:agentRoute[1],why:ultron?'wrong or missing secret key':'Ultron is off (demo)',ip:String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim()||null,refusedSinceLastLog:agentRejects}); agentRejects=0; } else agentRejects++;
        res.writeHead(404,{'Content-Type':'text/plain'}); return res.end('not found'); }
      const t0=Date.now(); let raw=''; if(req.method==='POST') { for await (const ch of req) { raw+=ch; if(raw.length>20000) break; } }
      const f=new URLSearchParams(raw), params={...Object.fromEntries(url.searchParams),...Object.fromEntries(f)}; delete params.k; delete params.s; delete params.t; delete params.silence;
      const p=(n)=>params[n]??null, sid=url.searchParams.get('s'), cid=sid?sid.slice(0,8):(agentRoute[1]==='in'?'inbound':null);
      if(agentRoute[1]==='status') { ultron.status({id:sid,test:url.searchParams.get('t'),params}); res.writeHead(200,{'Content-Type':'text/xml'}); return res.end('<?xml version="1.0" encoding="UTF-8"?><Response/>'); }
      const a={base:voiceCfg.baseUrl,key:ultronKey,id:sid,callSid:p('CallSid'),voice:styleOf(ultronSettings()),params};
      let out;
      try { out=await (agentRoute[1]==='in'?ultron.inbound({...a,from:p('From'),owner:voiceCfg.to})
        :agentRoute[1]==='start'?ultron.start(a):agentRoute[1]==='wait'?ultron.wait(a):ultron.turn({...a,speech:p('SpeechResult'),digits:p('Digits'),confidence:p('Confidence'),silence:url.searchParams.get('silence')==='1'})); }
      catch(e) { callTrace({call:cid,sid:p('CallSid'),step:'webhook-error',route:agentRoute[1],error:String(e?.stack||e).slice(0,800)}); out='<?xml version="1.0" encoding="UTF-8"?><Response><Say>Ultron hit an error. Goodbye.</Say><Hangup/></Response>'; }
      callTrace({call:cid,sid:p('CallSid'),step:'webhook',route:agentRoute[1],method:req.method,ms:Date.now()-t0,callStatus:p('CallStatus'),bytes:out.length});
      res.writeHead(200,{'Content-Type':'text/xml'}); return res.end(out);
    }
    if(url.pathname==='/health') {res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({running:true,mode:c.mode}));}
    if(url.pathname==='/ready') { const r=readiness(); res.writeHead(r.ready?200:503,{'Content-Type':'application/json'}); return res.end(JSON.stringify({ready:r.ready,mode:r.mode,at:r.at,blocking:r.blocking,warnings:r.warnings})); }
    if(url.pathname.startsWith('/api/')) {
      if(token && !authorized()) {res.writeHead(401);return res.end('Unauthorized');}
      if(!token && c.mode==='live') {res.writeHead(403);return res.end('Token required');}
      if(url.pathname==='/api/status' && req.method==='GET') {
        status.pumpportal=pumpPortalStatus(); status.pumpportalBuilder=ppCheck.result; status.rpcHealth=k.rpcHealth?.()||null;
        const snap={...engine.snapshot(),power:engine.d.dataOff?'off':'on',solscanUsage:k.solscanUsage?.()||null,voiceCall:voiceStatus(voiceCfg),ultron:ultronStatus(),morningPush:morningStatus(),heliusUsage:k.heliusUsage?.()||null,paper:c.mode==='paper'?paperSummary(engine.d.paperStats):undefined,balance:c.mode==='live'?(status.balance??null):engine.d.paperBalance,connection:status,
          wallet:{publicKey:c.wallet||null,signerAddress:k.kp?.publicKey||null,signer:c.mode==='live'?'local-ed25519':'paper-simulated',autonomous:c.mode==='live'&&!!k.kp,phantomBrowserVerification:true},
          held:heldNow(),readiness:readiness(),solUsd:solUsd(),timezone:c.timezone,leader:{label:k.config.leaderLabel||'Decu',address:k.config.leader||null},
          settings:{buySol:c.buySol,maxPositions:c.maxPositions,minLeaderUsd:c.minLeaderUsd,dailyCapUsd:c.dailyCapUsd||0,dailyLossLimit:c.dailyLossLimit||0,rules:{...rules},ruleDefaults:{...ruleDefaults},holdLimitSec:holdLimitMs/1000,gateSec:maxHoldMs/1000,autoTune:c.mode==='paper'&&val('BRAIN_AUTOTUNE','true')!=='false'}};
        res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(clean(snap)));
      }
      if(url.pathname==='/api/memory' && req.method==='GET') {const {memoryBank,memoryInsights}=await import('./study.mjs');res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(study?{bank:memoryBank(study.records),insights:memoryInsights(study.records)}:{bank:[]}));}
      if(url.pathname==='/api/brain/vault.zip' && req.method==='GET') {const z=thinking?.vaultZip?.(); if(!z){res.writeHead(404);return res.end('No second brain yet');} res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':`attachment; filename="decu-brain-${c.mode}.zip"`});return res.end(z);}
      if(url.pathname==='/api/brain/vault/sync' && req.method==='POST') {const r=await thinking?.pushVault?.(); res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(r||'GitHub sync is not set up (GITHUB_VAULT_TOKEN, GITHUB_VAULT_REPO), or nothing changed.');}
      if(url.pathname==='/api/brain/findings.md' && req.method==='GET') {res.writeHead(200,{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="decu-brain-findings-${c.mode}.md"`});return res.end(thinking?thinking.findings():'# No brain yet\n');}
      if(url.pathname==='/api/brain' && req.method==='GET') {res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(study?{...study.learning(),thinking:thinking?.status()||null}:{journey:null}));}
      if(url.pathname==='/api/study' && req.method==='GET') {res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(study?{...study.summary(),text:summaryText(study.summary()),active:[...study.active.keys()]}:{trades:0,text:'Study is off.'}));}
      if(url.pathname==='/api/wallet' && req.method==='GET') {
        res.writeHead(200,{'Content-Type':'application/json'});
        return res.end(JSON.stringify(clean({publicKey:c.wallet||null,signer:c.mode==='live'?'local-ed25519':'paper-simulated',autonomous:c.mode==='live'&&!!k.kp,phantomBrowserVerification:true})));
      }
      // POWER: OFF = no Helius / Solscan use at all (dashboard stays up). ?force=1 turns off with coins held (LIVE).
      if(req.method==='POST' && ['/api/power/on','/api/power/off'].includes(url.pathname)) {
        const problem=setPower(url.pathname.endsWith('/on'),{force:url.searchParams.get('force')==='1'});
        if(problem) { res.writeHead(409,{'Content-Type':'text/plain'}); return res.end(problem); }
        res.writeHead(200); return res.end('OK');
      }
      if(req.method==='POST' && ['/api/pause','/api/resume'].includes(url.pathname)) {
        engine.pause(url.pathname==='/api/pause');res.writeHead(200);return res.end('OK');
      }
      if(req.method==='POST' && ['/api/alerts/on','/api/alerts/off'].includes(url.pathname)) {
        engine.mute(url.pathname==='/api/alerts/off');res.writeHead(200);return res.end('OK');
      }
      const style=url.pathname.match(/^\/api\/style\/(auto|manual|off)$/);
      if(req.method==='POST' && style) {engine.style(style[1]);res.writeHead(200);return res.end('OK');}
      // EMERGENCY STOP: no new buys (both styles off). SELL ALL: sell every open position now (LIVE = real).
      if(req.method==='POST' && url.pathname==='/api/emergency') { engine.style('off'); engine.event('emergency-stop',{message:'emergency stop from the dashboard: no new buys'}); engine.save(); res.writeHead(200); return res.end('OK'); }
      if(req.method==='POST' && url.pathname==='/api/sell-all') {
        engine.style('off'); const held=Object.entries(engine.d.positions).filter(([,p])=>BigInt(p.raw||'0')>0n);
        for(const [mint,p] of held) exitNow(mint,p,'sell-all',null);
        engine.event('emergency-stop',{message:`sell everything from the dashboard: ${held.length} position(s)`}); res.writeHead(200); return res.end(String(held.length));
      }
      // DASHBOARD DATA (v4): the trade list (one compact row per studied Decu buy, gzip; ?after=ms for the newest only),
      // one trade in full, the Rolex goal, a coin sold from its card, the balance of a wallet connected in the browser.
      if(url.pathname==='/api/ready' && req.method==='GET') return sendJson(req,res,clean(readiness()));
      if(url.pathname==='/api/duel' && req.method==='GET') return sendJson(req,res,clean(duel ? {...duel.api(), pumpApi:pumpApi?.status() ?? {on:false}} : {on:false, note:c.mode!=='paper'?'The DIP vs FCAT duel runs in PAPER mode only.':'The DIP vs FCAT duel is off (DUEL=off).'}));
      if(url.pathname==='/api/trades' && req.method==='GET') {
        const after=Number(url.searchParams.get('after'))||0, recs=(study?.records||[]).filter(r=>!after||Date.parse(r.time)>after);
        return sendJson(req,res,clean({mode:c.mode,timezone:c.timezone,buySol:c.buySol,solUsd:solUsd(),total:study?.records?.length||0,generatedAt:Date.now(),rows:tradeRows(recs,{closed:engine.d.closedTrades||[],buySol:c.buySol})}));
      }
      if(url.pathname==='/api/trade' && req.method==='GET') {
        const mint=url.searchParams.get('mint'), time=Number(url.searchParams.get('time'));
        const r=study?.records?.findLast?.(x=>x.mint===mint && (!time || Date.parse(x.time)===time));
        if(!r) { res.writeHead(404,{'Content-Type':'text/plain'}); return res.end('Trade not found'); }
        const {tail,...rest}=r; return sendJson(req,res,clean({...rest,holderPath:Array.isArray(r.holderPath)?r.holderPath.slice(0,40):null,closed:(engine.d.closedTrades||[]).filter(t=>t.mint===mint).slice(-3)}));
      }
      if(url.pathname==='/api/goal' && req.method==='GET') {
        const px=solUsd(), held=heldNow(), openSol=held.reduce((a,h)=>a+(Number.isFinite(h.pnl)?h.pnl*h.costSol:0),0);
        return sendJson(req,res,clean(goal.summary({solUsd:px,mode:c.mode,open:{n:held.length,sol:openSol,usd:px>0?openSol*px:null,live:c.mode==='live'},entries:url.searchParams.get('entries')==='1'})));
      }
      const sellOne=url.pathname.match(/^\/api\/sell\/([1-9A-HJ-NP-Za-km-z]{32,44}|DEMO-\d+)$/);
      if(req.method==='POST' && sellOne) {
        // SELL ONE COIN from its card (LIVE = a real sell of all of it). Same path as the stop-loss: sell retries included.
        const mint=sellOne[1], p=engine.d.positions[mint];
        if(!p || BigInt(p.raw||'0')<=0n) { res.writeHead(404,{'Content-Type':'text/plain'}); return res.end('The bot does not hold this coin.'); }
        if(engine.d.jobs[mint]?.side==='sell' || engine.d.queues[mint]?.some(x=>x.side==='sell')) { res.writeHead(409,{'Content-Type':'text/plain'}); return res.end('A sell of this coin is already on its way.'); }
        const m=monitors.get(mint); exitNow(mint,p,'manual-sell',Number.isFinite(m?.last)?m.last:null,null);
        res.writeHead(200,{'Content-Type':'text/plain'}); return res.end('OK');
      }
      if(url.pathname==='/api/ultron' && req.method==='GET') return sendJson(req,res,ultronStatus());
      if(url.pathname==='/api/ultron/log' && req.method==='GET') { const call=url.searchParams.get('call')||null, limit=Math.min(3000,Math.max(1,Number(url.searchParams.get('limit'))||400));
        return sendJson(req,res,{file:callLog.file?path.basename(callLog.file):null,calls:callLog.calls(30),entries:callLog.recent({limit,call})}); }
      if(url.pathname==='/api/ultron/log.jsonl' && req.method==='GET') { res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Content-Disposition':`attachment; filename="ultron-calls-${new Date().toISOString().slice(0,10)}.jsonl"`}); return res.end(callLog.jsonl()); }
      if(url.pathname==='/api/ultron/settings' && req.method==='POST') { // voice and big-win calls only: never a trading setting
        const ch={}; for(const n of ['voice','style','bigWinOn','bigWinPct','bigWinPerDay']) if(url.searchParams.has(n)) ch[n]=url.searchParams.get(n);
        engine.d.ultron=cleanSettings(engine.d.ultron||{},ch); engine.saveSoon?.(); return sendJson(req,res,ultronStatus()); }
      if(url.pathname==='/api/ultron/samples' && req.method==='POST') {
        try { return sendJson(req,res,await ultronCall('voice samples',null,null,{samples:true})); } catch(e) { res.writeHead(400,{'Content-Type':'text/plain'}); return res.end(String(e.message).slice(0,300)); } }
      if(url.pathname==='/api/ultron/call' && req.method==='POST') {
        try { return sendJson(req,res,await ultronCall('you asked',null)); } catch(e) { res.writeHead(400,{'Content-Type':'text/plain'}); return res.end(String(e.message).slice(0,300)); } }
      if(url.pathname==='/api/call/test' && req.method==='POST') {
        if(!voiceCaller) { res.writeHead(503,{'Content-Type':'text/plain'}); return res.end('Voice calls are off in demo mode.'); }
        const t0=Date.now(), tid='test-'+crypto.randomBytes(3).toString('hex'); callTrace({call:tid,step:'call-requested',reason:'test call (recorded message)',to:voiceStatus(voiceCfg).to,provider:voiceCfg.provider});
        try { const r=await voiceCaller.call('ultron-test',{statusUrl:`${voiceCfg.baseUrl}/voice/agent/status?k=${ultronKey}&t=${tid}`}); if(r.sid) { testCalls.set(r.sid,tid); if(testCalls.size>50) testCalls.delete(testCalls.keys().next().value); } callTrace({call:tid,sid:r.sid,step:'call-placed',ms:Date.now()-t0,providerStatus:r.status,to:r.to,provider:r.provider,statusReports:r.statusReports}); engine.event('connection',{message:`Ultron test call placed to ${r.to} via ${r.provider} (${r.status})`}); return sendJson(req,res,r); }
        catch(e) { const why=String(e.message).slice(0,300); callTrace({call:tid,step:'call-failed',ms:Date.now()-t0,error:why}); engine.event('connection',{message:`Ultron test call failed: ${why}`}); res.writeHead(400,{'Content-Type':'text/plain'}); return res.end(why); }
      }
      if(url.pathname==='/api/pumpfun' && req.method==='GET') {
        const address=profileAddr(), base={address,on:!!pumpProfile,profileUrl:address?'https://pump.fun/profile/'+address:null};
        if(!address || !pumpProfile) return sendJson(req,res,{...base,trades:[],note:!pumpProfile?'Needs the Solscan key on the server (SOLSCAN_API_KEY).':'Add your pump.fun profile link below.'});
        if(engine.d.dataOff) return sendJson(req,res,{...base,trades:[],note:'Bot power is OFF: no lookups (no credits used).'});
        try { return sendJson(req,res,{...base,...await pumpProfile.trades(address,{refresh:url.searchParams.get('refresh')==='1'})}); }
        catch(e) { return sendJson(req,res,{...base,trades:[],error:String(e.message).slice(0,200)}); }
      }
      if(url.pathname==='/api/pumpfun/profile' && req.method==='POST') {
        const raw=url.searchParams.get('address')||'', a=raw?parseProfile(raw):null;
        if(raw && !a) { res.writeHead(400,{'Content-Type':'text/plain'}); return res.end('That is not a pump.fun profile link or a Solana address.'); }
        engine.d.pumpfunProfile=a; engine.save(); res.writeHead(200,{'Content-Type':'text/plain'}); return res.end(a?'Saved.':'Removed.');
      }
      if(url.pathname==='/api/wallet/balance' && req.method==='GET') {
        // the SOL balance of the wallet connected in the browser (Solflare, Phantom...): one RPC read, cached 30 s
        const a=url.searchParams.get('address')||'';
        if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) { res.writeHead(400,{'Content-Type':'text/plain'}); return res.end('Not a Solana address'); }
        if(!k.getBalanceSol || engine.d.dataOff) { res.writeHead(503,{'Content-Type':'text/plain'}); return res.end('Balance lookups are off (bot power OFF or demo).'); }
        const hit=balanceCache.get(a);
        if(!hit || Date.now()-hit.at>30000) { try { balanceCache.set(a,{sol:await k.getBalanceSol(a),at:Date.now()}); if(balanceCache.size>20) balanceCache.delete(balanceCache.keys().next().value); } catch(e) { res.writeHead(502,{'Content-Type':'text/plain'}); return res.end('Balance lookup failed: '+e.message); } }
        return sendJson(req,res,{address:a,...balanceCache.get(a)});
      }
      if(url.pathname==='/api/export.csv' && req.method==='GET') {const {toCsv}=await import('./study.mjs');res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="decu-trades-${c.mode}-${new Date().toISOString().slice(0,10)}.csv"`});return res.end(toCsv(study?study.records:[]));}
      if(url.pathname==='/api/analytics' && req.method==='GET') {res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(clean({...analyticsNow(),ntfy:k.ntfyUsage?.()||null})));}
      if(url.pathname==='/api/morning/send' && req.method==='POST') {const msg=await sendMorning({test:true});res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(msg);}
      if(url.pathname==='/api/analytics/send' && req.method==='POST') {const msg=await sendDigest();res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(msg);}
      if(url.pathname==='/api/research' && req.method==='GET') {res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(clean({...(study?study.research():{trades:0}),thinking:(()=>{const t=thinking?.status();return t?{vault:thinking.vaultStatus?.()||null,tests:t.tests,speed:t.speed,marketCaps:t.marketCaps,goal:t.goal,patterns:t.patterns,rank:t.rank,rules:t.rules,defaults:t.defaults,autoTune:t.autoTune,veto:t.veto,vetoes:t.vetoes,mirror:t.mirror,decisions:t.decisions.slice(-5)}:null;})(),live:{fees:fee(),feeMode:val('FEE_MODE','max'),push:!!k.stream?.connected?.(),priceChecks:status.priceChecks,sellDesk:desk?{...desk.snapshot(),liveSells:status.localSells||0,lastLiveSellMs:status.lastLocalSellMs??null,paperSellBuilds:status.paperSellBuilds||0,pushedBalances:status.pushedBalances||0}:null,solscan:k.solscanUsage?.()||null,pumpportal:{...pumpPortalStatus(),fastBuys:status.pumpportalFast||0,chainContexts:status.chainCtx||0,race:status.feedRace||null,builderCheck:ppCheck.result}}})));}
      if(req.method==='POST' && ['/api/autocopy/on','/api/autocopy/off'].includes(url.pathname)) {
        engine.autoCopy(url.pathname==='/api/autocopy/on');res.writeHead(200);return res.end('OK');
      }
      res.writeHead(404);return res.end('Not found');
    }
    const files={'/':'dashboard.html','/dashboard.js':'dashboard.js','/charts.js':'charts.js','/dashcalc.mjs':'dashcalc.mjs','/duelview.js':'duelview.js','/watch.js':'watch.js','/wallet.js':'wallet.js','/dashboard.css':'dashboard.css','/manifest.webmanifest':'manifest.webmanifest','/icon.svg':'icon.svg','/rolex.jpg':'rolex.jpg'};
    if(!files[url.pathname]) {res.writeHead(404);return res.end('Not found');}
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.jpg':'image/jpeg'};
    let body; try { body=fs.readFileSync(new URL(files[url.pathname],import.meta.url)); } catch { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200,{'Content-Type':types[path.extname(files[url.pathname])]});res.end(body);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  engine.event('started',{mode:c.mode,dashboard:`http://${host}:${port}`,note:demo?'SYNTHETIC DEMO; no chain or wallet connection':'confirmed leader signals; paper estimates are not guaranteed fills'});
  // ANALYTICS DIGEST to the phone: once every ANALYTICS_DIGEST_HOURS (24) when there are new bought trades,
  // or from the dashboard button. Built from the bot's own records (no data credits); each chart is one ntfy
  // message, capped per day (NTFY_CHARTS_PER_DAY) so trade alerts always keep their share.
  const analyticsNow=()=>buildAnalytics({records:study?.records||[],closed:engine.d.closedTrades||[],buySol:c.buySol,timezone:c.timezone});
  const sendDigest=async()=>{
    if(demo || !k.notify) return 'Phone alerts are not set up here (NTFY_TOPIC).';
    const a=analyticsNow(); if(!a.charts.length) return 'No bought trades to chart yet.';
    const tag=c.mode==='live'?'':c.mode==='paper'?'[PAPER] ':'[DEMO] ';
    let sent=0, capped=false;
    for(const m of digestMessages(a,{max:number('ANALYTICS_DIGEST_CHARTS',6),tag})) { const r=await k.notify({...m,priority:2,tags:['chart_with_upwards_trend'],kind:'chart'}); if(r==='sent') sent++; else if(r==='capped') { capped=true; break; } }
    engine.d.analyticsDigestAt=Date.now(); engine.d.analyticsDigestN=a.bought+a.closed; engine.saveSoon?.();
    const u=k.ntfyUsage?.();
    return `Sent ${sent} chart${sent===1?'':'s'} to your phone${capped?' (the daily chart cap is reached; more tomorrow)':''}.${u?` ${u.chartsLeft} chart messages left today; ${u.total} of ${u.max} ntfy messages used.`:''}`;
  };
  const digestTimer=demo?null:setInterval(()=>{
    if(stopped || !k.notify || engine.d.alertsOff || val('ANALYTICS_DIGEST','true')==='false') return;
    const n=boughtCount()+(engine.d.closedTrades?.length||0);
    if(Date.now()-(engine.d.analyticsDigestAt||0)>=number('ANALYTICS_DIGEST_HOURS',24)*3600e3 && n>(engine.d.analyticsDigestN||0)) sendDigest().then(m=>engine.event('analytics-digest',{message:m})).catch(()=>{});
  },number('ANALYTICS_CHECK_MS',600_000)); digestTimer?.unref?.();
  const boughtCount=()=>(study?.records||[]).filter(r=>r.taken!==false && !r.skipReason).length;
  // MORNING PUSH (morning.mjs): the bot's own daily briefing on the phone at MORNING_PUSH_AT (07:43) in TIMEZONE.
  // Built from what the bot already knows; no AI, no connectors, nothing it can change. MORNING_PUSH=false = off.
  let pkgVersion='0'; try { pkgVersion=JSON.parse(fs.readFileSync(new URL('./package.json',import.meta.url),'utf8')).version; } catch {}
  const morningAt=()=>val('MORNING_PUSH_AT','07:43'), morningOn=()=>val('MORNING_PUSH','true')!=='false';
  const morningFacts=()=>{
    const now=Date.now(), since=now-86_400_000;
    const rs=(study?.records||[]).filter(r=>r.taken!==false && !r.skipReason && Number.isFinite(r.fcat) && Date.parse(r.time)>=since);
    let mirror=null; try { mirror=rs.length?mirrorTotals(rs,{solUsd:solUsd()}):null; } catch {}
    return {mode:c.mode,version:pkgVersion,uptimeMs:now-startedAt,ready:readiness(),feed:engine.d.dataOff?'OFF (power off)':status.websocket,lastSignalAt:status.lastSignal,errors:status.errors,
      trades:rs,buySol:c.buySol,mirror,rankLine:thinking?.rankLine?.()||null,solUsd:solUsd(),solUsdPrev:engine.d.morningPush?.solUsd??null,helius:k.heliusUsage?.()||null,ntfy:k.ntfyUsage?.()||null,now};
  };
  const sendMorning=async({test=false}={})=>{
    if(demo || !k.notify) return 'Phone alerts are not set up here (NTFY_TOPIC).';
    const f=morningFacts(), m=morningBrief(f), r=await k.notify({...m,priority:3,tags:['sunrise'],kind:'morning'});
    if(!test) { engine.d.morningPush={...(engine.d.morningPush||{}),solUsd:f.solUsd??engine.d.morningPush?.solUsd??null,at:new Date().toISOString(),result:r}; engine.saveSoon?.(); }
    return r==='sent'?'Morning push sent to your phone.':`Not sent (${r}).`;
  };
  const morningTimer=demo?null:setInterval(()=>{
    if(stopped || !k.notify || engine.d.alertsOff || !morningOn()) return;
    const d=morningDue({now:Date.now(),timezone:c.timezone,at:morningAt(),lastDay:engine.d.morningPush?.day});
    if(!d.due) return;
    engine.d.morningPush={...(engine.d.morningPush||{}),day:d.day}; engine.saveSoon?.(); // mark first: never twice in a day
    sendMorning().then(m=>engine.event('morning-push',{message:m})).catch(e=>engine.event('error',{message:'morning push: '+e.message}));
  },60_000); morningTimer?.unref?.();
  const morningStatus=()=>({on:morningOn()&&!demo,at:morningAt(),timezone:c.timezone,alertsOff:!!engine.d.alertsOff,lastAt:engine.d.morningPush?.at||null,lastResult:engine.d.morningPush?.result||null});
  return {engine,server,study,thinking,rules,goal,duel,memory:ultronMemory,latency:latencyOf,setPower,desk,sendDigest,analytics:analyticsNow,stop:()=>{stopped=true;duel?.stop();clearInterval(readyTimer);study?.stop?.();goal?.flush?.();clearInterval(digestTimer);clearInterval(morningTimer);thinking?.stop?.();desk?.stop();ppFeed?.stop();if(engine.saveTimer){try{engine.save();}catch{}}for(const m of monitors?.values?.()??[]){try{m.unwatch?.();}catch{}}monitors?.clear();stopWatcher();stopSolscan();clearInterval(pruneTimer);clearInterval(watchdog);clearInterval(globalTimer);local?.blockhash?.stop();clearInterval(timer);clearInterval(balanceTimer);clearInterval(demonstration);ultron?.stop?.();clearTimeout(ultronCallBack);clearInterval(reminderTimer);server.close();}};
}
