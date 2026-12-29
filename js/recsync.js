// 打卡比对里的「待确认」表:从排班打卡对账算出迟到 / OT,按了确认才写进迟到记录 / OT记录
// 计算规则用 js/reconcile-core.js(和排班打卡对账同一套)
var recSyncItems = [];      // 这个月还没处理的
var recSyncSkipped = [];    // 按过「忽略」的
var recSyncInfo = { unlinked: [], review: 0 };
var recSyncBusy = false;
var recSyncSeq = 0;

var REC_KIND = { late: { title: '⏰ 迟到', table: 'attendance_late' }, ot: { title: '🕘 OT', table: 'attendance_ot' } };

function recSyncMonth(){
  var el = document.getElementById('recsync-month');
  if(!el.value){
    var t = new Date();
    el.value = t.getFullYear() + '-' + String(t.getMonth()+1).padStart(2,'0');
  }
  return el.value;
}

async function loadRecSync(){
  var box = document.getElementById('recsync-box');
  var my = ++recSyncSeq;
  var month = recSyncMonth();
  box.innerHTML = '<div class="empty-state">计算中…</div>';
  try{
    var ym = month.split('-').map(Number), y = ym[0], m = ym[1];
    var days = new Date(y, m, 0).getDate();
    var res = await Promise.all([
      sb.from('att_staff').select('*'),
      sb.from('att_roster').select('*').eq('month', month),
      sb.from('att_override').select('*').eq('month', month),
      sb.from('att_punch').select('*').eq('month', month),
      sb.from('att_sync_skip').select('*').gte('date', month+'-01').lte('date', month+'-'+String(days).padStart(2,'0'))
    ]);
    if(my !== recSyncSeq) return;
    for(var i=0;i<res.length;i++) if(res[i].error) throw res[i].error;
    await fetchAttendanceRecords(); // 拿最新的,已经带进去的不会重复出现
    if(my !== recSyncSeq) return;
    computeRecSync(month, days, res[0].data, res[1].data, res[2].data, res[3].data, res[4].data);
    renderRecSync();
  }catch(e){
    if(my !== recSyncSeq) return;
    var msg = (e && e.message) || String(e);
    var hint = /att_sync_skip|emp_id|schema cache|does not exist/i.test(msg) ? '<br>👉 请先在 Supabase 的 SQL Editor 跑过「打卡同步」那段 SQL,再按「重新计算」。' : '';
    box.innerHTML = '<div class="empty-state">读取失败:' + esc(msg) + hint + '</div>';
  }
}

function computeRecSync(month, days, staff, roster, overrides, punches, skips){
  var y = +month.slice(0,4), m = +month.slice(5);
  var t = new Date(), cur = t.getFullYear() + '-' + String(t.getMonth()+1).padStart(2,'0');
  var last = month === cur ? Math.min(days, t.getDate()) : (month > cur ? 0 : days);

  var people = {}; // 每个店/部门的打卡资料(后厨没单独上传就用前场同一个文件)
  function peopleOf(store){
    if(people[store]) return people[store];
    var all = {};
    ['machine','feedme'].forEach(function(src){
      var find = function(s){ return punches.find(function(p){ return p.store===s && p.source===src; }); };
      var row = find(store) || (store.indexOf('-boh')>-1 ? find(store.replace('-boh','')) : null);
      if(row) Object.assign(all, row.people || {});
    });
    return (people[store] = all);
  }

  var seen = {}, items = [], skipped = [], review = 0, otWait = 0, unlinked = [];
  staff.forEach(function(s){
    var emp = s.emp_id && employees.find(function(e){ return e.id === s.emp_id; });
    if(!emp){ unlinked.push(s.name || '(没名字)'); return; }
    var rosterRow = roster.find(function(r){ return r.store===s.store && r.staff_id===s.id; });
    var codes = (rosterRow && rosterRow.codes) || [];
    var rec = staffRec(peopleOf(s.store), s.punch_name, s.punch_name2);
    for(var d=1; d<=last; d++){
      var o = overrides.find(function(x){ return x.store===s.store && x.staff_id===s.id && x.day===d; });
      var ev = evalDay(codes[d-1] || '', new Date(y, m-1, d), rec ? rec[d] : null, o ? { t: o.times || '', note: o.note || '' } : undefined, s.punch_mode || '');
      if(ev.status !== 'ok'){
        if(ev.status === 'review' && ev.raw.length && !(o && o.note && !o.times)) review++;
        continue;
      }
      var date = month + '-' + String(d).padStart(2,'0');
      var add = function(kind, time, notes){
        var key = emp.id + '|' + date + '|' + kind;
        if(seen[key]) return;
        seen[key] = true;
        var records = kind === 'late' ? lateRecords : otRecords;
        if(records.some(function(r){ return r.employeeId===emp.id && r.date===date; })) return; // 已经有记录
        var item = { key: key, kind: kind, empId: emp.id, company: emp.company, name: emp.nameEn + (emp.nameCn ? ' ' + emp.nameCn : ''), short: s.name, date: date, time: time, notes: notes };
        var isSkipped = skips.some(function(k){ return k.emp_id===emp.id && k.date===date && k.kind===kind; });
        (isSkipped ? skipped : items).push(item);
      };
      if(ev.late > 0 || ev.backLate > 0){
        var parts = [], times = [];
        if(ev.late > 0){ parts.push('上班迟到 ' + ev.late + ' 分钟'); times.push(ev.t[0]); }
        if(ev.backLate > 0){ parts.push('休息迟回 ' + ev.backLate + ' 分钟'); times.push(ev.t[2]); }
        var money = s.is_pt ? 'PT 不扣款' : (ev.deduct ? '扣 RM' + ev.deduct : '5 分钟内不扣款');
        add('late', times.join(' / '), parts.join('、') + '(' + money + ')');
      }
      var over = overMinutes(ev);
      // OT 要先在「排班打卡对账」按过「算 OT」才会出现在这里
      if(over >= OT_MIN && (!o || o.ot_ok == null) && !otRecords.some(function(r){ return r.employeeId===emp.id && r.date===date; })) otWait++;
      if(over >= OT_MIN && o && o.ot_ok === true){
        var segs = SHIFTS[ev.code][ev.we ? 'we' : 'wd'];
        add('ot', ev.t[ev.t.length-1], 'OT ' + over + ' 分钟(排班 ' + segs[segs.length-1][1] + ' 下班)');
      }
    }
  });
  var order = function(a,b){ return a.date.localeCompare(b.date) || a.name.localeCompare(b.name); };
  recSyncItems = items.sort(order);
  recSyncSkipped = skipped.sort(order);
  recSyncInfo = { unlinked: unlinked, review: review, otWait: otWait };
}

function renderRecSync(){
  var box = document.getElementById('recsync-box');
  var admin = isAdmin();
  var html = '';
  if(recSyncInfo.unlinked.length){
    html += '<p style="font-size:12px;color:var(--warning);">⚠️ ' + recSyncInfo.unlinked.length + ' 位员工还没配对 HRMS 员工,他们的迟到/OT 不会出现:' + esc(recSyncInfo.unlinked.join('、')) + '。到「排班打卡对账 → ① 员工名单」配对。</p>';
  }
  if(recSyncInfo.review){
    html += '<p style="font-size:12px;color:var(--warning);">⚠️ 还有 ' + recSyncInfo.review + ' 天打卡有问题没处理(排班打卡对账的「待核对」),处理完才会出现在这里。</p>';
  }
  if(recSyncInfo.otWait){
    html += '<p style="font-size:12px;color:var(--warning);">⚠️ 还有 ' + recSyncInfo.otWait + ' 笔 OT 你还没看。到「排班打卡对账 → ④ 对账结果 → OT 格子」按「算 OT」,按过的才会出现在这里。</p>';
  }
  ['late','ot'].forEach(function(kind){
    var list = recSyncItems.filter(function(x){ return x.kind===kind; });
    html += '<p style="font-weight:600;margin:14px 0 6px;">' + REC_KIND[kind].title + ' 待确认(' + list.length + ' 笔)</p>';
    if(!list.length){ html += '<div class="empty-state">没有待确认的</div>'; return; }
    html += '<div style="overflow:auto;max-height:360px;"><table style="width:100%;border-collapse:collapse;font-size:13px;"><thead><tr>'
      + (admin ? '<th style="text-align:left;padding:6px;"><input type="checkbox" data-all="' + kind + '" title="全选" /></th>' : '')
      + '<th style="text-align:left;padding:6px;">员工</th><th style="text-align:left;padding:6px;">日期</th><th style="text-align:left;padding:6px;">打卡时间</th><th style="text-align:left;padding:6px;">说明</th>'
      + (admin ? '<th style="padding:6px;"></th>' : '') + '</tr></thead><tbody>'
      + list.map(function(x){
        return '<tr style="border-top:1px solid var(--border);">'
          + (admin ? '<td style="padding:6px;"><input type="checkbox" data-pick="' + kind + '" value="' + esc(x.key) + '" /></td>' : '')
          + '<td style="padding:6px;">' + esc(x.name) + ' <span style="color:var(--text-muted);font-size:11px;">' + esc(x.short) + ' · ' + esc(x.company) + '</span></td>'
          + '<td style="padding:6px;white-space:nowrap;">' + x.date + '</td>'
          + '<td style="padding:6px;white-space:nowrap;">' + esc(x.time) + '</td>'
          + '<td style="padding:6px;">' + esc(x.notes) + '</td>'
          + (admin ? '<td style="padding:6px;white-space:nowrap;"><button class="small" data-ok="' + esc(x.key) + '">确认</button> <button class="secondary small" data-skip="' + esc(x.key) + '">忽略</button></td>' : '')
          + '</tr>';
      }).join('') + '</tbody></table></div>';
    if(admin){
      html += '<div style="margin-top:8px;"><button class="small" data-okpick="' + kind + '">确认打勾的,带进' + (kind==='late'?'迟到记录':'OT记录') + '</button> <button class="secondary small" data-skippick="' + kind + '">忽略打勾的</button></div>';
    }
  });
  if(recSyncSkipped.length){
    html += '<details style="margin-top:12px;font-size:13px;"><summary>已忽略 ' + recSyncSkipped.length + ' 笔</summary>'
      + recSyncSkipped.map(function(x){
        return '<div style="padding:4px 0;">' + x.date + ' · ' + esc(x.name) + ' · ' + esc(x.notes)
          + (admin ? ' <button class="secondary small" data-restore="' + esc(x.key) + '">恢复</button>' : '') + '</div>';
      }).join('') + '</details>';
  }
  html += '<p class="msg" id="recsync-msg"></p>';
  box.innerHTML = html;
}

async function recSyncAct(action, list){
  if(!isAdmin() || recSyncBusy) return;
  var msg = document.getElementById('recsync-msg');
  if(!list.length){ if(msg) msg.textContent = '请先打勾'; return; }
  recSyncBusy = true;
  try{
    if(action === 'ok'){
      for(var kind in REC_KIND){
        var rows = list.filter(function(x){ return x.kind===kind; }).map(function(x){
          return objToRow(ATT_FIELD_MAP, { employeeId: x.empId, company: x.company, date: x.date, time: x.time, notes: x.notes + ' · 来自排班打卡对账' });
        });
        if(!rows.length) continue;
        var r = await sb.from(REC_KIND[kind].table).insert(rows);
        if(r.error) throw r.error;
      }
    } else if(action === 'skip'){
      var r2 = await sb.from('att_sync_skip').upsert(list.map(function(x){ return { emp_id: x.empId, date: x.date, kind: x.kind }; }), { onConflict: 'emp_id,date,kind' });
      if(r2.error) throw r2.error;
    } else {
      var x0 = list[0];
      var r3 = await sb.from('att_sync_skip').delete().eq('emp_id', x0.empId).eq('date', x0.date).eq('kind', x0.kind);
      if(r3.error) throw r3.error;
    }
    await loadRecSync();
    renderLateList();
    renderOtList();
  }catch(e){
    alert('操作失败:' + ((e && e.message) || e));
    await loadRecSync();
  }finally{
    recSyncBusy = false;
  }
}

document.addEventListener('click', function(ev){
  var box = document.getElementById('recsync-box');
  if(!box || !box.contains(ev.target)) return;
  var el = ev.target;
  var byKey = function(list, key){ return list.filter(function(x){ return x.key===key; }); };
  var picked = function(kind){
    var keys = Array.prototype.map.call(box.querySelectorAll('input[data-pick="' + kind + '"]:checked'), function(c){ return c.value; });
    return recSyncItems.filter(function(x){ return keys.indexOf(x.key) > -1; });
  };
  if(el.dataset.all){
    box.querySelectorAll('input[data-pick="' + el.dataset.all + '"]').forEach(function(c){ c.checked = el.checked; });
  } else if(el.dataset.ok) recSyncAct('ok', byKey(recSyncItems, el.dataset.ok));
  else if(el.dataset.skip) recSyncAct('skip', byKey(recSyncItems, el.dataset.skip));
  else if(el.dataset.okpick) recSyncAct('ok', picked(el.dataset.okpick));
  else if(el.dataset.skippick) recSyncAct('skip', picked(el.dataset.skippick));
  else if(el.dataset.restore) recSyncAct('restore', byKey(recSyncSkipped, el.dataset.restore));
});
