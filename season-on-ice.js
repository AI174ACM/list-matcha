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
