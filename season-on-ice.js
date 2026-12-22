/* Отметки оператора после среза Дениса. Все сочетания составов учитываются. */
function seasonOnIceMatch(match, players) {
  const normalize = name => String(name || '').trim().toLowerCase().replace(/ё/g,'е');
  const roster = new Map();
  const usedNumbers = new Set(match.ev.filter(e=>e.n!=null).map(e=>Number(e.n)));
  for (const player of match.roster) {
    if (player.pos === 'в' || (player.out && !usedNumbers.has(Number(player.n)))) continue;
    const number = Number(player.n);
    if (roster.has(number)) throw new Error('Повтор номера в составе оператора');
    // Сверяем личность с историей ВХЛ. Ни номер на майке, ни произвольный ID
    // из импортированного матча сами по себе не устанавливают игрока.
    const name = normalize(player.name);
    const candidates = players.filter(p=>name && (normalize(p.name)===name || normalize(p.name).split(' ')[0]===name));
    let known;
    if (player.id != null) {
      known = candidates.find(p=>p.id===Number(player.id));
    } else {
      const withNumber = candidates.filter(p=>Number(p.n)===number);
      if (withNumber.length===1) known=withNumber[0];
      else if (candidates.length===1 && normalize(candidates[0].name)===name) known=candidates[0];
    }
    roster.set(number,known?.id);
  }
  const result = {byId:{},incompleteGoals:0,unmatchedMarks:0};
  const stats = id => result.byId[id] || (result.byId[id]={plus:0,minus:0});
  const marks = new Map();
  for (const e of match.ev) {
    if (e.k !== 'pm' || e.gid == null || e.n == null) continue;
    if (!marks.has(e.gid)) marks.set(e.gid,[]);
    marks.get(e.gid).push(e);
  }
  for (const goal of match.ev) {
    if (goal.p < 1 || goal.p > 4 || !['g','ga'].includes(goal.k)) continue;
    const field = goal.k === 'g' ? 'plus' : 'minus';
    const sign = field === 'plus' ? 1 : -1;
    const onIce = new Set((marks.get(goal.gid)||[])
      .filter(e=>e.v===sign && e.p===goal.p).map(e=>Number(e.n)));
    const count = /^([3-6])x[3-6]$/.exec(goal.sit || '');
    if (!count || onIce.size!==Number(count[1])) result.incompleteGoals++;
    for (const n of onIce) {
      const id = roster.get(n);
      if (id != null) stats(id)[field]++;
      else result.unmatchedMarks++;
    }
  }
  return result;
}

async function loadSeasonOnIce(history, operator, request) {
  const through = history?.onIceBaseline?.through;
  if (!through) return null;
  const total = {through,asOf:through,matchCount:0,byId:{},incompleteGoals:0,unmatchedMarks:0};
  const iso = date => {
    const parts = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(date||'');
    return parts ? parts[3]+'-'+parts[2].padStart(2,'0')+'-'+parts[1].padStart(2,'0') : '';
  };
  const seenIds = new Set(), fixtures = new Map();
  const eligible = [];
  for (const row of operator.matches) {
    const date = iso(row.date);
    if (row.why || date<=through || seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    eligible.push(row);
  }
  // Записи могут быть исправлены или удалены. Каждый расчёт собирается заново.
  // Ограничиваем число одновременных обращений к веб-приложению таблицы.
  for (let i=0;i<eligible.length;i+=3) {
    const batch = await Promise.all(eligible.slice(i,i+3).map(async row=>{
      const {match} = await request({op:'get',id:row.id});
      if (match?.id!==row.id || iso(match.date)!==iso(row.date) || !Array.isArray(match.ev) || !Array.isArray(match.roster)) {
        throw new Error('Журнал оператора изменился во время загрузки');
      }
      // Между op:season и op:get оператор мог очистить матч, убрать период
      // или заменить журнал. Повторяем правила полноты действующего приёмника.
      const periods = new Set(match.ev.map(e=>e.p));
      if ((row.away && row.away!==match.away) || match.ev.some(e=>e.src && e.src!=='ввод') ||
          ![1,2,3].every(p=>periods.has(p))) {
        throw new Error('Журнал оператора больше не соответствует расчёту сезона');
      }
      const fixture = [iso(match.date),match.home,match.away].map(x=>String(x||'').trim().toLowerCase()).join('|');
      return {date:iso(match.date),fixture,delta:seasonOnIceMatch(match,history.players)};
    }));
    for (const {date,fixture,delta} of batch) {
      // Повторная запись того же матча под другим ID не прибавляется дважды.
      const signature = JSON.stringify(delta);
      if (fixtures.has(fixture)) {
        if (fixtures.get(fixture)!==signature) throw new Error('Различающиеся журналы одного матча');
        continue;
      }
      fixtures.set(fixture,signature);
      total.matchCount++;
      if (date>total.asOf) total.asOf=date;
      total.incompleteGoals+=delta.incompleteGoals;
      total.unmatchedMarks+=delta.unmatchedMarks;
      for (const [id,stats] of Object.entries(delta.byId)) {
        const entry = total.byId[id] || (total.byId[id]={plus:0,minus:0});
        entry.plus+=stats.plus;
        entry.minus+=stats.minus;
      }
    }
  }
  return total;
}

/* Сводка Дениса уже включает все матчи по through. Дополнение рассчитано
   только по более поздним журналам. null означает неизвестное число. */
function seasonOnIceTotals(history, operator, playerId) {
  const baseline = history?.onIceBaseline;
  const base = baseline?.byId?.[playerId];
  const journal = operator?.onIce;
  const delta = baseline && journal?.through === baseline.through ? journal.byId?.[playerId] : undefined;
  function count(side) {
    const start = base?.[side];
    if (!Number.isSafeInteger(start) || start < 0) return null;
    if (!delta) return start;
    const extra = delta[side];
    return Number.isSafeInteger(extra) && extra >= 0 ? start + extra : null;
  }
  return {plus:count('plus'), minus:count('minus')};
}

function seasonOnIceSource(history, operator) {
  const through = history?.onIceBaseline?.through;
  if (!through) return 'Плюсы и минусы · нет данных';
  const day = iso => iso.split('-').reverse().join('.');
  const parts = ['Плюсы и минусы · сводка Дениса по '+day(through)];
  const journal = operator?.onIce;
  if (journal?.through === through && journal.matchCount > 0) {
    parts.push('журнал по '+day(journal.asOf));
    if (journal.incompleteGoals) parts.push('есть голы с неполным составом на льду');
    if (journal.unmatchedMarks) parts.push('есть отметки без установленного игрока');
  }
  if (operator?.onIceError) parts.push('новые матчи оператора не сверены');
  return parts.join(' · ');
}

/* Штраф в разделе «Данные оператора» — только из ВХЛ (Антон, 22.12.2026). Записи оператора не меняются:
   заменяются минуты в расчёте сезона. Источник — протокол матча на сайте; пока его нет — удаления онлайн-протокола,
   сохранённые в журнале. Сумма сверяется с итогом ВХЛ; хоть один матч не сошёлся — штраф не показывается вовсе. */
function seasonProtocolPenalties(html) {
  const doc = new DOMParser().parseFromString(html,'text/html');
  const clean = el => String(el?.textContent||'').replace(/\s+/g,' ').trim();
  const nodes = [...doc.querySelectorAll('h4,table')], lists = [];
  let title = '';
  for (const node of nodes) {
    if (node.tagName==='H4') {if(!node.closest('table'))title=clean(node);continue}
    if (title==='Челмет' && [...node.querySelectorAll('th')].some(th=>clean(th)==='Нарушение')) lists.push(node);
  }
  if (lists.length!==1) return null;
  const list = [];let total = null;
  for (const tr of lists[0].querySelectorAll('tbody tr')) {
    const cells = [...tr.children].map(clean);
    if (cells[0]==='Всего:') {total=Number(cells[1]);continue}
    const time = /^(\d+):([0-5]\d)$/.exec(cells[0]||'');
    if (!time) continue;
    if (!/^\d+$/.test(cells[2]||'')) return null;
    const player = /^(\d+)\.\s*(.+)$/.exec(cells[1]||'');
    list.push({n:player?Number(player[1]):null,name:player?player[2]:'',min:Number(cells[2]),
      p:Math.min(4,Math.floor(Number(time[1])/20)+1)});
  }
  return list.reduce((sum,e)=>sum+e.min,0)===total ? list : null;
}

async function loadSeasonPenalties(history, operator, request, protocol) {
  const iso = date => String(date||'').split('.').reverse().map(x=>x.padStart(2,'0')).join('-');
  const counted = operator.matches.filter(m=>!m.why), result = [];
  for (let i=0;i<counted.length;i+=4) result.push(...await Promise.all(counted.slice(i,i+4).map(async row=>{
    const game = history?.matches?.find(m=>m.date===iso(row.date));
    if (game) {const list=seasonProtocolPenalties(await protocol(game.id));if(list)return list}
    const saved = (await request({op:'get',id:row.id})).match?.leaguePenalties;
    if (saved?.complete) return saved.list.filter(e=>e.side==='us');
    throw new Error('Нет сверенных удалений ВХЛ за '+row.date);
  })));
  return result;   // порядок как в списке матчей: последние сверху
}

function applySeasonPenalties(operator, lists) {
  const team = operator.team, all = [team.t,...Object.values(team.per),...operator.players.flatMap(p=>[p.t,p.t5])];
  for (const t of all) t.pen = lists ? 0 : null;
  if (!lists) return;
  const norm = s => String(s||'').toLowerCase().replace(/ё/g,'е').trim();
  lists.forEach((list,i)=>list.forEach(e=>{
    team.t.pen+=e.min;if(team.per[e.p])team.per[e.p].pen+=e.min;
    if (e.n==null) return;   // командный штраф игроку не приписывается
    const surname = norm(e.name).split(' ')[0];
    const same = operator.players.filter(p=>norm(p.name).split(' ')[0]===surname);
    const player = same.length===1 ? same[0] : same.find(p=>Number(p.n)===e.n);
    if (!player) return;
    player.t.pen+=e.min;if(i<operator.last)player.t5.pen+=e.min;
  }));
}
