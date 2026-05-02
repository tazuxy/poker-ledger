import React, { useState, useEffect, useMemo } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import { Plus, Trash2, Edit3, TrendingUp, Award, DollarSign, Trophy, X, Check, Clock, Coins, Download, Upload } from 'lucide-react';

const CURRENCIES = [
  { code: 'VND', symbol: '₫', locale: 'vi-VN' },
  { code: 'PHP', symbol: '₱', locale: 'en-PH' },
  { code: 'USD', symbol: '$', locale: 'en-US' },
  { code: 'JPY', symbol: '¥', locale: 'ja-JP' },
  { code: 'EUR', symbol: '€', locale: 'de-DE' },
];

// Approximate FX rates to USD — for cross-currency normalization only.
// These are STATIC estimates. For accurate accounting, use per-currency totals.
const FX_TO_USD = {
  VND: 1 / 25500,
  PHP: 1 / 58,
  USD: 1,
  JPY: 1 / 155,
  EUR: 1.08,
};

const GAME_TYPES = ['NLH', 'PLO', 'PLO5', 'Mixed', 'Other'];

const STORAGE_KEY = 'poker_sessions_v2';

const formatMoney = (amount, currency) => {
  const cur = CURRENCIES.find(c => c.code === currency) || CURRENCIES[0];
  try {
    return new Intl.NumberFormat(cur.locale, {
      style: 'currency',
      currency: cur.code,
      maximumFractionDigits: cur.code === 'VND' || cur.code === 'JPY' ? 0 : 2,
    }).format(amount);
  } catch {
    return `${cur.symbol}${amount.toLocaleString()}`;
  }
};

const emptyTourney = {
  type: 'tournament',
  date: new Date().toISOString().slice(0, 10),
  name: '',
  venue: '',
  currency: 'VND',
  buyIn: '',
  rebuy: '',
  prize: '',
  participants: '',
  finalRank: '',
  itm: false,
  notes: '',
};

const emptyCash = {
  type: 'cash',
  date: new Date().toISOString().slice(0, 10),
  venue: '',
  currency: 'VND',
  gameType: 'NLH',
  smallBlind: '',
  bigBlind: '',
  totalBuyIn: '',
  cashOut: '',
  startTime: '',
  endTime: '',
  notes: '',
};

// Compute net for any session
const computeNet = (s) => {
  if (s.type === 'tournament') {
    return (Number(s.prize) || 0) - ((Number(s.buyIn) || 0) + (Number(s.rebuy) || 0));
  }
  return (Number(s.cashOut) || 0) - (Number(s.totalBuyIn) || 0);
};

const computeBuyIn = (s) => {
  if (s.type === 'tournament') {
    return (Number(s.buyIn) || 0) + (Number(s.rebuy) || 0);
  }
  return Number(s.totalBuyIn) || 0;
};

// Compute hours played for cash session
const computeHours = (s) => {
  if (s.type !== 'cash' || !s.startTime || !s.endTime) return 0;
  const start = new Date(`${s.date}T${s.startTime}`);
  let end = new Date(`${s.date}T${s.endTime}`);
  if (end < start) end.setDate(end.getDate() + 1); // overnight
  return (end - start) / (1000 * 60 * 60);
};

// CSV columns — both types share most columns; type-specific fields blank when N/A
const CSV_COLUMNS = [
  'id', 'type', 'date', 'currency', 'venue', 'notes',
  // tournament
  'name', 'buyIn', 'rebuy', 'prize', 'participants', 'finalRank', 'itm',
  // cash
  'gameType', 'smallBlind', 'bigBlind', 'totalBuyIn', 'cashOut', 'startTime', 'endTime',
];

const escapeCSV = (val) => {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
};

// Proper CSV parser handling quoted fields, escaped quotes, and embedded newlines
const parseCSV = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  // Strip BOM if present
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    } else {
      if (ch === '"') { inQuotes = true; i++; continue; }
      if (ch === ',') { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++; continue;
    }
  }
  // Flush last field/row
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.length > 1 || (r.length === 1 && r[0] !== ''));
};

const exportToCSV = (sessions) => {
  const header = CSV_COLUMNS.join(',');
  const rows = sessions.map(s =>
    CSV_COLUMNS.map(col => {
      const v = s[col];
      if (typeof v === 'boolean') return v ? 'true' : 'false';
      return escapeCSV(v);
    }).join(',')
  );
  const csv = [header, ...rows].join('\n');
  const bom = '\uFEFF'; // BOM for Excel UTF-8 compatibility
  const blob = new Blob([bom + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const today = new Date().toISOString().slice(0, 10);
  a.download = `poker_ledger_${today}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

const importFromCSV = (text) => {
  const rows = parseCSV(text);
  if (rows.length < 2) throw new Error('CSVが空、またはヘッダーしかありません');
  const header = rows[0].map(h => h.trim());
  const idIdx = header.indexOf('id');
  const typeIdx = header.indexOf('type');
  const dateIdx = header.indexOf('date');
  if (typeIdx === -1 || dateIdx === -1) {
    throw new Error('必須列(type, date)が見つかりません');
  }

  const numericFields = ['buyIn', 'rebuy', 'prize', 'participants', 'finalRank', 'smallBlind', 'bigBlind', 'totalBuyIn', 'cashOut'];
  const imported = [];

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    if (cells.length === 1 && cells[0] === '') continue; // skip empty
    const obj = {};
    header.forEach((col, idx) => {
      let val = (cells[idx] !== undefined ? cells[idx] : '').trim();
      if (numericFields.includes(col)) {
        obj[col] = val === '' ? 0 : Number(val);
      } else if (col === 'itm') {
        obj[col] = val.toLowerCase() === 'true';
      } else {
        obj[col] = val;
      }
    });
    if (!obj.type || !obj.date) continue;
    if (!obj.id) obj.id = `${obj.type[0]}_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 7)}`;
    if (!obj.currency) obj.currency = 'VND';
    imported.push(obj);
  }
  return imported;
};

export default function PokerSessionTracker() {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyTourney);
  const [chartCurrency, setChartCurrency] = useState('USD');
  const [filterType, setFilterType] = useState('all'); // all | tournament | cash

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        setSessions(JSON.parse(raw));
      }
    } catch (e) {
      console.error('Load failed:', e);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (loading) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch (e) {
      console.error('Save failed:', e);
    }
  }, [sessions, loading]);

  const filteredSessions = useMemo(() => {
    if (filterType === 'all') return sessions;
    return sessions.filter(s => s.type === filterType);
  }, [sessions, filterType]);

  const sortedAsc = useMemo(
    () => [...filteredSessions].sort((a, b) => new Date(a.date) - new Date(b.date)),
    [filteredSessions]
  );

  const stats = useMemo(() => {
    let totalBuyInUSD = 0;
    let totalReturnUSD = 0;
    let itmCount = 0;
    let tourneyCount = 0;
    let cashCount = 0;
    let cashHours = 0;
    let cashNetUSD = 0;
    const byCurrency = {};

    filteredSessions.forEach(s => {
      const buyIn = computeBuyIn(s);
      const net = computeNet(s);
      const ret = buyIn + net; // prize or cashOut
      const fx = FX_TO_USD[s.currency] || 1;

      totalBuyInUSD += buyIn * fx;
      totalReturnUSD += ret * fx;

      if (s.type === 'tournament') {
        tourneyCount++;
        if (s.itm) itmCount++;
      } else {
        cashCount++;
        cashHours += computeHours(s);
        cashNetUSD += net * fx;
      }

      if (!byCurrency[s.currency]) {
        byCurrency[s.currency] = { buyIn: 0, net: 0, count: 0 };
      }
      byCurrency[s.currency].buyIn += buyIn;
      byCurrency[s.currency].net += net;
      byCurrency[s.currency].count += 1;
    });

    const netUSD = totalReturnUSD - totalBuyInUSD;
    const roi = totalBuyInUSD > 0 ? (netUSD / totalBuyInUSD) * 100 : 0;
    const itmRate = tourneyCount > 0 ? (itmCount / tourneyCount) * 100 : 0;
    const hourlyUSD = cashHours > 0 ? cashNetUSD / cashHours : 0;

    return {
      total: filteredSessions.length,
      tourneyCount,
      cashCount,
      itmCount,
      itmRate,
      roi,
      netUSD,
      totalBuyInUSD,
      cashHours,
      hourlyUSD,
      byCurrency,
    };
  }, [filteredSessions]);

  const chartData = useMemo(() => {
    const targetFx = FX_TO_USD[chartCurrency] || 1;
    let cumulative = 0;
    return sortedAsc.map(s => {
      const net = computeNet(s);
      const netInUSD = net * (FX_TO_USD[s.currency] || 1);
      const netInTarget = netInUSD / targetFx;
      cumulative += netInTarget;
      return {
        date: s.date,
        name: s.type === 'tournament' ? s.name : `${s.gameType || 'Cash'} ${s.smallBlind || ''}/${s.bigBlind || ''}`,
        net: Math.round(netInTarget * 100) / 100,
        cumulative: Math.round(cumulative * 100) / 100,
      };
    });
  }, [sortedAsc, chartCurrency]);

  const openNewTourney = () => {
    setForm(emptyTourney);
    setEditingId(null);
    setShowForm(true);
  };

  const openNewCash = () => {
    setForm(emptyCash);
    setEditingId(null);
    setShowForm(true);
  };

  const handleExport = () => {
    if (sessions.length === 0) {
      alert('エクスポートするデータがありません');
      return;
    }
    exportToCSV(sessions);
  };

  const handleImport = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target.result;
        const imported = importFromCSV(text);
        if (imported.length === 0) {
          alert('インポート可能なレコードが見つかりませんでした');
          return;
        }
        const choice = sessions.length === 0
          ? 'replace'
          : confirm(
              `${imported.length}件のレコードを読み込みます。\n\n` +
              `[OK] = 既存データに追加(IDが同じものは上書き)\n` +
              `[キャンセル] = 中止\n\n` +
              `続行しますか?`
            ) ? 'merge' : 'cancel';

        if (choice === 'cancel') return;

        if (choice === 'replace') {
          setSessions(imported);
        } else {
          // Merge by id
          const map = new Map(sessions.map(s => [s.id, s]));
          imported.forEach(s => map.set(s.id, s));
          setSessions(Array.from(map.values()));
        }
        alert(`${imported.length}件のレコードをインポートしました`);
      } catch (err) {
        alert(`インポート失敗: ${err.message}`);
      }
    };
    reader.readAsText(file);
    event.target.value = ''; // reset so same file can be re-selected
  };

  const openEdit = (s) => {
    if (s.type === 'tournament') {
      setForm({
        type: 'tournament',
        date: s.date,
        name: s.name,
        venue: s.venue || '',
        currency: s.currency,
        buyIn: String(s.buyIn || ''),
        rebuy: String(s.rebuy || ''),
        prize: String(s.prize || ''),
        participants: String(s.participants || ''),
        finalRank: String(s.finalRank || ''),
        itm: !!s.itm,
        notes: s.notes || '',
      });
    } else {
      setForm({
        type: 'cash',
        date: s.date,
        venue: s.venue || '',
        currency: s.currency,
        gameType: s.gameType || 'NLH',
        smallBlind: String(s.smallBlind || ''),
        bigBlind: String(s.bigBlind || ''),
        totalBuyIn: String(s.totalBuyIn || ''),
        cashOut: String(s.cashOut || ''),
        startTime: s.startTime || '',
        endTime: s.endTime || '',
        notes: s.notes || '',
      });
    }
    setEditingId(s.id);
    setShowForm(true);
  };

  const handleSubmit = () => {
    if (!form.date) {
      alert('日付は必須です');
      return;
    }
    if (form.type === 'tournament' && !form.name.trim()) {
      alert('トナメ名は必須です');
      return;
    }

    let record;
    if (form.type === 'tournament') {
      record = {
        id: editingId || `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type: 'tournament',
        date: form.date,
        name: form.name.trim(),
        venue: form.venue.trim(),
        currency: form.currency,
        buyIn: Number(form.buyIn) || 0,
        rebuy: Number(form.rebuy) || 0,
        prize: Number(form.prize) || 0,
        participants: Number(form.participants) || 0,
        finalRank: Number(form.finalRank) || 0,
        itm: form.itm,
        notes: form.notes,
      };
    } else {
      record = {
        id: editingId || `c_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type: 'cash',
        date: form.date,
        venue: form.venue.trim(),
        currency: form.currency,
        gameType: form.gameType,
        smallBlind: Number(form.smallBlind) || 0,
        bigBlind: Number(form.bigBlind) || 0,
        totalBuyIn: Number(form.totalBuyIn) || 0,
        cashOut: Number(form.cashOut) || 0,
        startTime: form.startTime,
        endTime: form.endTime,
        notes: form.notes,
      };
    }

    if (editingId) {
      setSessions(prev => prev.map(s => (s.id === editingId ? record : s)));
    } else {
      setSessions(prev => [...prev, record]);
    }
    setShowForm(false);
    setEditingId(null);
  };

  const handleDelete = (id) => {
    if (confirm('本当に削除しますか?')) {
      setSessions(prev => prev.filter(s => s.id !== id));
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-stone-950 flex items-center justify-center">
        <div className="text-stone-400 italic">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-950 text-stone-100" style={{ fontFamily: "'Cormorant Garamond', Georgia, serif" }}>
      <div
        className="fixed inset-0 pointer-events-none opacity-30"
        style={{
          background: 'radial-gradient(ellipse at top, rgba(20, 83, 45, 0.15), transparent 60%), radial-gradient(ellipse at bottom, rgba(120, 53, 15, 0.08), transparent 50%)',
        }}
      />

      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        {/* Header */}
        <header className="mb-8 sm:mb-12 border-b border-stone-800 pb-6 sm:pb-8">
          <div className="flex items-baseline justify-between flex-wrap gap-4">
            <div>
              <h1 className="text-4xl sm:text-5xl font-light tracking-tight" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>
                <span className="text-emerald-500">♠</span> Poker Ledger
              </h1>
              <p className="text-stone-400 mt-2 italic">A private record of play</p>
            </div>
            <div className="flex gap-2 flex-wrap">
              <button
                onClick={openNewTourney}
                className="bg-emerald-700 hover:bg-emerald-600 text-stone-50 px-4 py-2.5 rounded-sm flex items-center gap-2 transition-colors uppercase tracking-widest text-xs font-sans"
              >
                <Trophy size={14} /> Tournament
              </button>
              <button
                onClick={openNewCash}
                className="bg-amber-800 hover:bg-amber-700 text-stone-50 px-4 py-2.5 rounded-sm flex items-center gap-2 transition-colors uppercase tracking-widest text-xs font-sans"
              >
                <Coins size={14} /> Cash
              </button>
              <button
                onClick={handleExport}
                title="Export to CSV"
                className="bg-stone-800 hover:bg-stone-700 text-stone-300 px-3 py-2.5 rounded-sm flex items-center gap-2 transition-colors uppercase tracking-widest text-xs font-sans border border-stone-700"
              >
                <Download size={14} /> <span className="hidden sm:inline">Export</span>
              </button>
              <label
                title="Import from CSV"
                className="bg-stone-800 hover:bg-stone-700 text-stone-300 px-3 py-2.5 rounded-sm flex items-center gap-2 transition-colors uppercase tracking-widest text-xs font-sans cursor-pointer border border-stone-700"
              >
                <Upload size={14} /> <span className="hidden sm:inline">Import</span>
                <input type="file" accept=".csv,text/csv" onChange={handleImport} className="hidden" />
              </label>
            </div>
          </div>
        </header>

        {/* Filter tabs */}
        <div className="flex gap-1 bg-stone-900/50 p-1 rounded-sm mb-8 inline-flex font-sans text-xs">
          {[
            { key: 'all', label: 'All' },
            { key: 'tournament', label: 'Tournaments' },
            { key: 'cash', label: 'Cash' },
          ].map(t => (
            <button
              key={t.key}
              onClick={() => setFilterType(t.key)}
              className={`px-4 py-1.5 uppercase tracking-wider transition-colors ${
                filterType === t.key ? 'bg-emerald-700 text-stone-50' : 'text-stone-500 hover:text-stone-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Stats */}
        <section className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 mb-10">
          <StatCard
            icon={<Trophy size={16} />}
            label="Sessions"
            value={stats.total}
            sub={`${stats.tourneyCount} tourney • ${stats.cashCount} cash`}
          />
          <StatCard
            icon={<Award size={16} />}
            label="ITM Rate"
            value={stats.tourneyCount > 0 ? `${stats.itmRate.toFixed(1)}%` : '—'}
            sub={stats.tourneyCount > 0 ? `${stats.itmCount} / ${stats.tourneyCount}` : 'no tourneys'}
          />
          <StatCard
            icon={<TrendingUp size={16} />}
            label="ROI"
            value={stats.totalBuyInUSD > 0 ? `${stats.roi >= 0 ? '+' : ''}${stats.roi.toFixed(1)}%` : '—'}
            sub="all currencies → USD"
            valueColor={stats.roi >= 0 ? 'text-emerald-400' : 'text-rose-400'}
          />
          <StatCard
            icon={<DollarSign size={16} />}
            label="Net (USD eq.)"
            value={`${stats.netUSD >= 0 ? '+' : ''}$${Math.round(stats.netUSD).toLocaleString()}`}
            sub={stats.cashHours > 0 ? `Cash $${stats.hourlyUSD.toFixed(1)}/hr • ${stats.cashHours.toFixed(1)}h` : `buy-in $${Math.round(stats.totalBuyInUSD).toLocaleString()}`}
            valueColor={stats.netUSD >= 0 ? 'text-emerald-400' : 'text-rose-400'}
          />
        </section>

        {/* Per-currency breakdown */}
        {Object.keys(stats.byCurrency).length > 0 && (
          <section className="mb-10">
            <h2 className="text-xs uppercase tracking-[0.3em] text-stone-500 mb-4 font-sans">Net by Currency</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {Object.entries(stats.byCurrency).map(([cur, d]) => (
                <div key={cur} className="bg-stone-900/50 border border-stone-800 px-4 py-3 rounded-sm">
                  <div className="text-stone-500 text-xs uppercase tracking-wider font-sans">{cur} • {d.count} sessions</div>
                  <div className={`text-xl mt-1 ${d.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {d.net >= 0 ? '+' : ''}{formatMoney(d.net, cur)}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Cumulative chart */}
        {chartData.length > 0 && (
          <section className="mb-10 bg-stone-900/40 border border-stone-800 rounded-sm p-4 sm:p-6">
            <div className="flex items-baseline justify-between mb-6 flex-wrap gap-3">
              <div>
                <h2 className="text-2xl font-light" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>Cumulative Performance</h2>
                <p className="text-stone-500 text-sm italic">Net result over time, normalized</p>
              </div>
              <div className="flex flex-wrap gap-1 bg-stone-950 p-1 rounded-sm font-sans text-xs">
                {CURRENCIES.map(c => (
                  <button
                    key={c.code}
                    onClick={() => setChartCurrency(c.code)}
                    className={`px-2.5 py-1.5 uppercase tracking-wider transition-colors ${
                      chartCurrency === c.code ? 'bg-emerald-700 text-stone-50' : 'text-stone-500 hover:text-stone-300'
                    }`}
                  >
                    {c.code}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ width: '100%', height: 280 }}>
              <ResponsiveContainer>
                <LineChart data={chartData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#292524" />
                  <XAxis dataKey="date" stroke="#78716c" tick={{ fontSize: 10, fontFamily: 'sans-serif' }} />
                  <YAxis stroke="#78716c" tick={{ fontSize: 10, fontFamily: 'sans-serif' }} tickFormatter={(v) => v.toLocaleString()} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#1c1917', border: '1px solid #44403c', borderRadius: '2px', fontFamily: 'sans-serif' }}
                    labelStyle={{ color: '#d6d3d1' }}
                    formatter={(value) => [formatMoney(value, chartCurrency), 'Cumulative']}
                  />
                  <ReferenceLine y={0} stroke="#57534e" strokeDasharray="2 2" />
                  <Line type="monotone" dataKey="cumulative" stroke="#10b981" strokeWidth={2} dot={{ fill: '#10b981', r: 3 }} activeDot={{ r: 5 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>
        )}

        {/* Session list */}
        <section>
          <h2 className="text-xs uppercase tracking-[0.3em] text-stone-500 mb-4 font-sans">Records</h2>
          {filteredSessions.length === 0 ? (
            <div className="border border-dashed border-stone-800 rounded-sm py-16 sm:py-20 text-center">
              <div className="text-5xl sm:text-6xl text-stone-700 mb-4">♠ ♥ ♣ ♦</div>
              <p className="text-stone-500 italic">No sessions yet. Add your first entry to begin.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {[...filteredSessions].sort((a, b) => new Date(b.date) - new Date(a.date)).map(s => (
                <SessionCard key={s.id} session={s} onEdit={() => openEdit(s)} onDelete={() => handleDelete(s.id)} />
              ))}
            </div>
          )}
        </section>

        <footer className="text-center text-stone-700 text-xs mt-16 pb-4 font-sans tracking-widest uppercase">
          Stored locally • Export regularly to back up
        </footer>
      </div>

      {/* Form modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-start sm:items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-stone-900 border border-stone-700 rounded-sm max-w-2xl w-full my-4 sm:my-8 max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-stone-900 border-b border-stone-800 px-5 sm:px-6 py-4 flex items-center justify-between z-10">
              <h2 className="text-xl sm:text-2xl font-light" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>
                {editingId ? 'Edit' : 'New'} {form.type === 'tournament' ? 'Tournament' : 'Cash Session'}
              </h2>
              <button onClick={() => setShowForm(false)} className="text-stone-500 hover:text-stone-200 p-1">
                <X size={22} />
              </button>
            </div>

            <div className="p-5 sm:p-6 space-y-5 font-sans">
              {/* Type toggle (only when creating new) */}
              {!editingId && (
                <div className="flex gap-1 bg-stone-950 p-1 rounded-sm">
                  <button
                    type="button"
                    onClick={() => setForm({ ...emptyTourney, date: form.date, currency: form.currency })}
                    className={`flex-1 py-2 text-xs uppercase tracking-widest transition-colors ${
                      form.type === 'tournament' ? 'bg-emerald-700 text-stone-50' : 'text-stone-500'
                    }`}
                  >
                    Tournament
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm({ ...emptyCash, date: form.date, currency: form.currency })}
                    className={`flex-1 py-2 text-xs uppercase tracking-widest transition-colors ${
                      form.type === 'cash' ? 'bg-amber-800 text-stone-50' : 'text-stone-500'
                    }`}
                  >
                    Cash Game
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Date *">
                  <input
                    type="date"
                    value={form.date}
                    onChange={e => setForm({ ...form, date: e.target.value })}
                    className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none"
                  />
                </Field>
                <Field label="Currency">
                  <select
                    value={form.currency}
                    onChange={e => setForm({ ...form, currency: e.target.value })}
                    className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none"
                  >
                    {CURRENCIES.map(c => (
                      <option key={c.code} value={c.code}>{c.code} ({c.symbol})</option>
                    ))}
                  </select>
                </Field>
              </div>

              {form.type === 'tournament' ? (
                <TournamentFields form={form} setForm={setForm} />
              ) : (
                <CashFields form={form} setForm={setForm} />
              )}

              <Field label="Notes / 反省点">
                <textarea
                  value={form.notes}
                  onChange={e => setForm({ ...form, notes: e.target.value })}
                  rows={4}
                  placeholder="今日の反省、気づき、ハンド分析など"
                  className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none resize-none"
                />
              </Field>

              <div className="flex gap-3 pt-2">
                <button
                  onClick={() => setShowForm(false)}
                  className="flex-1 bg-stone-800 hover:bg-stone-700 text-stone-200 px-6 py-3 rounded-sm uppercase tracking-widest text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSubmit}
                  className="flex-1 bg-emerald-700 hover:bg-emerald-600 text-stone-50 px-6 py-3 rounded-sm uppercase tracking-widest text-xs transition-colors"
                >
                  {editingId ? 'Save' : 'Add Entry'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TournamentFields({ form, setForm }) {
  return (
    <>
      <Field label="Tournament Name *">
        <input
          type="text"
          value={form.name}
          onChange={e => setForm({ ...form, name: e.target.value })}
          placeholder="e.g. Saturday Deepstack"
          className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none"
        />
      </Field>

      <Field label="Venue">
        <input
          type="text"
          value={form.venue}
          onChange={e => setForm({ ...form, venue: e.target.value })}
          placeholder="e.g. Pro Poker Club Saigon"
          className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none"
        />
      </Field>

      <div className="grid grid-cols-3 gap-3">
        <Field label="Buy-in">
          <input type="number" value={form.buyIn} onChange={e => setForm({ ...form, buyIn: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
        <Field label="Rebuy">
          <input type="number" value={form.rebuy} onChange={e => setForm({ ...form, rebuy: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
        <Field label="Prize">
          <input type="number" value={form.prize} onChange={e => setForm({ ...form, prize: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Final Rank">
          <input type="number" value={form.finalRank} onChange={e => setForm({ ...form, finalRank: e.target.value })}
            placeholder="e.g. 5"
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
        <Field label="Total Participants">
          <input type="number" value={form.participants} onChange={e => setForm({ ...form, participants: e.target.value })}
            placeholder="e.g. 80"
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
      </div>

      <label className="flex items-center gap-3 cursor-pointer select-none py-1">
        <button type="button" onClick={() => setForm({ ...form, itm: !form.itm })}
          className={`w-5 h-5 border rounded-sm flex items-center justify-center transition-colors ${
            form.itm ? 'bg-emerald-700 border-emerald-600' : 'border-stone-600 bg-stone-950'
          }`}>
          {form.itm && <Check size={14} className="text-stone-50" />}
        </button>
        <span className="text-stone-200">In The Money (ITM) — 賞金獲得</span>
      </label>
    </>
  );
}

function CashFields({ form, setForm }) {
  const buyIn = Number(form.totalBuyIn) || 0;
  const cashOut = Number(form.cashOut) || 0;
  const net = cashOut - buyIn;
  const bb = Number(form.bigBlind) || 0;
  const hours = (() => {
    if (!form.startTime || !form.endTime || !form.date) return 0;
    const start = new Date(`${form.date}T${form.startTime}`);
    let end = new Date(`${form.date}T${form.endTime}`);
    if (end < start) end.setDate(end.getDate() + 1);
    return (end - start) / (1000 * 60 * 60);
  })();
  const bbPerHour = (bb > 0 && hours > 0) ? (net / bb / hours) : null;
  const moneyPerHour = (hours > 0) ? (net / hours) : null;

  return (
    <>
      <Field label="Venue">
        <input type="text" value={form.venue} onChange={e => setForm({ ...form, venue: e.target.value })}
          placeholder="e.g. Pro Poker Club Saigon"
          className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
      </Field>

      <div className="grid grid-cols-3 gap-3">
        <Field label="Game">
          <select value={form.gameType} onChange={e => setForm({ ...form, gameType: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none">
            {GAME_TYPES.map(g => <option key={g} value={g}>{g}</option>)}
          </select>
        </Field>
        <Field label="Small Blind">
          <input type="number" value={form.smallBlind} onChange={e => setForm({ ...form, smallBlind: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
        <Field label="Big Blind">
          <input type="number" value={form.bigBlind} onChange={e => setForm({ ...form, bigBlind: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Total Buy-in (含リバイ)">
          <input type="number" value={form.totalBuyIn} onChange={e => setForm({ ...form, totalBuyIn: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
        <Field label="Cash-out">
          <input type="number" value={form.cashOut} onChange={e => setForm({ ...form, cashOut: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
      </div>

      {(buyIn > 0 || cashOut > 0) && (
        <div className="bg-stone-950/60 border border-stone-800 rounded-sm px-4 py-3">
          <div className="text-[10px] uppercase tracking-widest text-stone-500">Auto-calculated Net</div>
          <div className={`text-2xl mt-1 ${net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`} style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>
            {net >= 0 ? '+' : ''}{formatMoney(net, form.currency)}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Start Time">
          <input type="time" value={form.startTime} onChange={e => setForm({ ...form, startTime: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
        <Field label="End Time">
          <input type="time" value={form.endTime} onChange={e => setForm({ ...form, endTime: e.target.value })}
            className="w-full bg-stone-950 border border-stone-700 rounded-sm px-3 py-2.5 text-stone-100 focus:border-emerald-600 focus:outline-none" />
        </Field>
      </div>

      {hours > 0 && (
        <div className="bg-stone-950/60 border border-stone-800 rounded-sm px-4 py-3 grid grid-cols-3 gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-widest text-stone-500">Hours</div>
            <div className="text-stone-200 mt-0.5">{hours.toFixed(1)}h</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-widest text-stone-500">Per Hour</div>
            <div className={`mt-0.5 ${moneyPerHour >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {moneyPerHour !== null ? `${moneyPerHour >= 0 ? '+' : ''}${formatMoney(moneyPerHour, form.currency)}` : '—'}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-widest text-stone-500">BB / hour</div>
            <div className={`mt-0.5 ${bbPerHour !== null && bbPerHour >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {bbPerHour !== null ? `${bbPerHour >= 0 ? '+' : ''}${bbPerHour.toFixed(1)}` : '—'}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function SessionCard({ session: s, onEdit, onDelete }) {
  const buyIn = computeBuyIn(s);
  const net = computeNet(s);
  const isTourney = s.type === 'tournament';
  const hours = computeHours(s);

  return (
    <div className="bg-stone-900/40 border border-stone-800 hover:border-stone-700 rounded-sm p-4 sm:p-5 transition-colors">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className={`text-[10px] uppercase tracking-widest px-2 py-0.5 rounded-sm border font-sans ${
              isTourney ? 'bg-emerald-900/40 text-emerald-300 border-emerald-800/50' : 'bg-amber-900/40 text-amber-300 border-amber-800/50'
            }`}>
              {isTourney ? 'Tournament' : 'Cash'}
            </span>
            <h3 className="text-xl sm:text-2xl font-medium" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>
              {isTourney ? s.name : `${s.gameType || 'Cash'} ${s.smallBlind || '?'}/${s.bigBlind || '?'}`}
            </h3>
            {isTourney && s.itm && (
              <span className="bg-amber-900/40 text-amber-300 text-[10px] uppercase tracking-widest px-2 py-0.5 rounded-sm border border-amber-800/50 font-sans">
                ★ ITM
              </span>
            )}
          </div>
          <div className="text-stone-500 text-sm mt-1 font-sans flex flex-wrap gap-x-3 gap-y-1">
            <span>{s.date}</span>
            {s.venue && <span>• {s.venue}</span>}
            {isTourney && s.finalRank > 0 && (
              <span>• <span className="text-stone-300">{s.finalRank}{s.participants > 0 ? ` / ${s.participants}` : ''}</span></span>
            )}
            {!isTourney && hours > 0 && <span>• {hours.toFixed(1)}h</span>}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={onEdit} className="text-stone-500 hover:text-stone-200 p-2 transition-colors" title="Edit">
            <Edit3 size={16} />
          </button>
          <button onClick={onDelete} className="text-stone-500 hover:text-rose-400 p-2 transition-colors" title="Delete">
            <Trash2 size={16} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 mt-4 pt-4 border-t border-stone-800/60 font-sans text-sm">
        <Detail label="Buy-in" value={formatMoney(buyIn, s.currency)} />
        {isTourney ? (
          <>
            <Detail label="Rebuy" value={formatMoney(Number(s.rebuy) || 0, s.currency)} muted={!s.rebuy} />
            <Detail label="Prize" value={formatMoney(Number(s.prize) || 0, s.currency)} />
          </>
        ) : (
          <>
            <Detail label="Cash-out" value={formatMoney(Number(s.cashOut) || 0, s.currency)} />
            <Detail
              label="$/hr"
              value={hours > 0 ? `${net / hours >= 0 ? '+' : ''}${formatMoney(net / hours, s.currency)}` : '—'}
              color={net >= 0 ? 'text-stone-200' : 'text-stone-400'}
              muted={hours === 0}
            />
          </>
        )}
        <Detail
          label="Net"
          value={`${net >= 0 ? '+' : ''}${formatMoney(net, s.currency)}`}
          color={net >= 0 ? 'text-emerald-400' : 'text-rose-400'}
        />
      </div>

      {s.notes && (
        <div className="mt-4 pt-4 border-t border-stone-800/60">
          <div className="text-[10px] uppercase tracking-widest text-stone-600 mb-1 font-sans">Notes</div>
          <p className="text-stone-300 italic leading-relaxed whitespace-pre-wrap">{s.notes}</p>
        </div>
      )}
    </div>
  );
}

function StatCard({ icon, label, value, sub, valueColor = 'text-stone-100' }) {
  return (
    <div className="bg-stone-900/40 border border-stone-800 rounded-sm px-4 sm:px-5 py-3 sm:py-4">
      <div className="flex items-center gap-2 text-stone-500 text-[10px] sm:text-xs uppercase tracking-widest font-sans">
        {icon}
        <span>{label}</span>
      </div>
      <div className={`text-2xl sm:text-3xl mt-2 ${valueColor}`} style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>
        {value}
      </div>
      {sub && <div className="text-stone-600 text-[10px] sm:text-xs mt-1 font-sans">{sub}</div>}
    </div>
  );
}

function Detail({ label, value, color = 'text-stone-200', muted = false }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-widest text-stone-600">{label}</div>
      <div className={`mt-0.5 ${muted ? 'text-stone-600' : color}`}>{value}</div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <label className="block text-[11px] uppercase tracking-widest text-stone-500 mb-2">{label}</label>
      {children}
    </div>
  );
}
