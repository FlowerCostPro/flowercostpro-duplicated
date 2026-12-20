import React, { useState, useMemo } from 'react';
import { TriangleAlert, Download, Printer, Undo2 } from 'lucide-react';
import { ProductLoss, LossReason } from '../types/Product';
import { useToast } from './Toast';

interface LossReportProps {
  losses: ProductLoss[];
  onUndoLoss: (lossId: string) => Promise<void>;
}

type PeriodKey = 'all' | '30' | '90' | '365' | 'year' | 'pick-month' | 'pick-year';

const REASON_LABELS: Record<LossReason, string> = {
  spoiled: 'Spoiled',
  damaged: 'Damaged',
  unsold: 'Unsold / wilted',
  other: 'Other'
};

const PERIOD_LABELS: Record<PeriodKey, string> = {
  all: 'All time',
  '30': 'Last 30 days',
  '90': 'Last 90 days',
  '365': 'Last 12 months',
  year: 'This year',
  'pick-month': 'Choose month…',
  'pick-year': 'Choose year…'
};

const LossReport: React.FC<LossReportProps> = ({ losses, onUndoLoss }) => {
  const { showToast } = useToast();
  const [period, setPeriod] = useState<PeriodKey>('90');
  const [pickedMonth, setPickedMonth] = useState(() =>
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
  );
  const [pickedYear, setPickedYear] = useState(() => new Date().getFullYear());

  const yearsWithLosses = useMemo(() => {
    const years = new Set<number>(losses.map((l) => l.lossDate.getFullYear()));
    years.add(new Date().getFullYear());
    return [...years].sort((a, b) => b - a);
  }, [losses]);

  const filtered = useMemo(() => {
    const now = new Date();
    if (period === 'pick-month') {
      const [y, m] = pickedMonth.split('-').map(Number);
      return losses.filter((l) => l.lossDate.getFullYear() === y && l.lossDate.getMonth() + 1 === m);
    }
    if (period === 'pick-year') {
      return losses.filter((l) => l.lossDate.getFullYear() === pickedYear);
    }
    return losses.filter((loss) => {
      if (period === 'all') return true;
      if (period === 'year') return loss.lossDate.getFullYear() === now.getFullYear();
      const days = parseInt(period);
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - days);
      return loss.lossDate >= cutoff;
    });
  }, [losses, period, pickedMonth, pickedYear]);

  const totalValue = filtered.reduce((sum, l) => sum + (l.unitCost ?? 0) * l.quantity, 0);

  // When viewing a single month, also compute that whole year's totals for context.
  const yearTotal = useMemo(() => {
    if (period !== 'pick-month') return null;
    const [y] = pickedMonth.split('-').map(Number);
    const yearLosses = losses.filter((l) => l.lossDate.getFullYear() === y);
    return {
      year: y,
      count: yearLosses.length,
      value: yearLosses.reduce((sum, l) => sum + (l.unitCost ?? 0) * l.quantity, 0)
    };
  }, [losses, period, pickedMonth]);

  const byReason = useMemo(() => {
    const map = new Map<LossReason, { count: number; value: number }>();
    filtered.forEach((l) => {
      const entry = map.get(l.reason) ?? { count: 0, value: 0 };
      entry.count += 1;
      entry.value += (l.unitCost ?? 0) * l.quantity;
      map.set(l.reason, entry);
    });
    return [...map.entries()].sort((a, b) => b[1].value - a[1].value);
  }, [filtered]);

  const byProduct = useMemo(() => {
    const map = new Map<string, { quantity: number; value: number; reasonCounts: Map<LossReason, number> }>();
    filtered.forEach((l) => {
      const entry = map.get(l.productName) ?? { quantity: 0, value: 0, reasonCounts: new Map() };
      entry.quantity += l.quantity;
      entry.value += (l.unitCost ?? 0) * l.quantity;
      entry.reasonCounts.set(l.reason, (entry.reasonCounts.get(l.reason) ?? 0) + 1);
      map.set(l.productName, entry);
    });
    return [...map.entries()].sort((a, b) => b[1].value - a[1].value);
  }, [filtered]);

  const byMonth = useMemo(() => {
    const map = new Map<string, { count: number; value: number }>();
    filtered.forEach((l) => {
      const key = `${l.lossDate.getFullYear()}-${String(l.lossDate.getMonth() + 1).padStart(2, '0')}`;
      const entry = map.get(key) ?? { count: 0, value: 0 };
      entry.count += 1;
      entry.value += (l.unitCost ?? 0) * l.quantity;
      map.set(key, entry);
    });
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  const handleExport = () => {
    const rows = [
      ['Date', 'Product', 'Quantity', 'Reason', 'Unit Cost', 'Total Value', 'Recorded By', 'Notes'],
      ...filtered.map((l) => [
        l.lossDate.toLocaleDateString(),
        l.productName,
        l.quantity.toString(),
        REASON_LABELS[l.reason],
        (l.unitCost ?? 0).toFixed(2),
        ((l.unitCost ?? 0) * l.quantity).toFixed(2),
        l.recordedByName ?? '',
        l.notes ?? ''
      ])
    ];
    const csv = rows
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `product-losses-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Loss report exported.', 'success');
  };

  const handleUndo = async (loss: ProductLoss) => {
    try {
      await onUndoLoss(loss.id);
      showToast(`Undone — ${loss.quantity} × ${loss.productName} returned to inventory`, 'success');
    } catch {
      showToast('Failed to undo the loss. Please try again.', 'error');
    }
  };

  if (losses.length === 0) {
    return (
      <div className="bg-white rounded-lg shadow-md p-6">
        <div className="flex items-center gap-2 mb-4">
          <TriangleAlert className="w-5 h-5 text-amber-600" />
          <h2 className="text-xl font-semibold text-gray-800">Loss Report</h2>
        </div>
        <div className="text-center py-8">
          <TriangleAlert className="w-12 h-12 text-gray-300 mx-auto mb-3" />
          <p className="text-gray-500">No product losses recorded yet.</p>
          <p className="text-gray-400 text-sm mt-1">
            When staff or you record a loss from the product library, it shows up here with totals by product, reason, and period.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg shadow-md p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-2">
          <TriangleAlert className="w-5 h-5 text-amber-600" />
          <h2 className="text-xl font-semibold text-gray-800">Loss Report</h2>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value as PeriodKey)}
            className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
          >
            {(Object.keys(PERIOD_LABELS) as PeriodKey[]).map((key) => (
              <option key={key} value={key}>{PERIOD_LABELS[key]}</option>
            ))}
          </select>
          {period === 'pick-month' && (
            <input
              type="month"
              value={pickedMonth}
              onChange={(e) => setPickedMonth(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          )}
          {period === 'pick-year' && (
            <select
              value={pickedYear}
              onChange={(e) => setPickedYear(parseInt(e.target.value))}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {yearsWithLosses.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          )}
          <button
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50 transition-colors"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50 transition-colors"
          >
            <Printer className="w-4 h-4" />
            Print
          </button>
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
          <p className="text-sm text-amber-700">Total loss value</p>
          <p className="text-2xl font-bold text-amber-800">${totalValue.toFixed(2)}</p>
        </div>
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-4">
          <p className="text-sm text-gray-600">Losses recorded</p>
          <p className="text-2xl font-bold text-gray-800">{filtered.length}</p>
        </div>
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-4">
          <p className="text-sm text-gray-600">Products affected</p>
          <p className="text-2xl font-bold text-gray-800">{byProduct.length}</p>
        </div>
      </div>

      {/* Year total (shown when a specific month is selected) */}
      {period === 'pick-month' && yearTotal && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
          <p className="text-sm text-blue-700">{yearTotal.year} total (all months)</p>
          <p className="text-2xl font-bold text-blue-800">${yearTotal.value.toFixed(2)}</p>
          <p className="text-xs text-blue-600 mt-1">{yearTotal.count} losses recorded in {yearTotal.year}</p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        {/* By reason */}
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-3">By reason</h3>
          <div className="space-y-2">
            {byReason.map(([reason, data]) => (
              <div key={reason} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-md text-sm">
                <span className="text-gray-700">{REASON_LABELS[reason]}</span>
                <span className="text-gray-500">{data.count} · <strong className="text-gray-800">${data.value.toFixed(2)}</strong></span>
              </div>
            ))}
          </div>
        </div>

        {/* By month */}
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-3">By month</h3>
          <div className="space-y-2">
            {byMonth.slice(0, 6).map(([month, data]) => (
              <div key={month} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-md text-sm">
                <span className="text-gray-700">{month}</span>
                <span className="text-gray-500">{data.count} · <strong className="text-gray-800">${data.value.toFixed(2)}</strong></span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* By product */}
      <h3 className="text-sm font-semibold text-gray-700 mb-3">By product</h3>
      <div className="overflow-x-auto mb-6">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left text-gray-500">
              <th className="py-2 pr-4 font-medium">Product</th>
              <th className="py-2 pr-4 font-medium">Quantity lost</th>
              <th className="py-2 pr-4 font-medium">Reasons</th>
              <th className="py-2 pr-4 font-medium text-right">Value</th>
            </tr>
          </thead>
          <tbody>
            {byProduct.map(([name, data]) => (
              <tr key={name} className="border-b border-gray-100">
                <td className="py-2 pr-4 text-gray-800">{name}</td>
                <td className="py-2 pr-4 text-gray-600">{Math.round(data.quantity * 100) / 100}</td>
                <td className="py-2 pr-4 text-gray-500 text-xs">
                  {[...data.reasonCounts.entries()].map(([r, c]) => `${REASON_LABELS[r]} (${c})`).join(', ')}
                </td>
                <td className="py-2 pr-4 text-right font-medium text-gray-800">${data.value.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Individual losses */}
      <h3 className="text-sm font-semibold text-gray-700 mb-3">All losses in this period</h3>
      <div className="space-y-2">
        {filtered.map((loss) => (
          <div key={loss.id} className="flex items-center justify-between px-3 py-2 border border-gray-100 rounded-md text-sm">
            <div className="min-w-0">
              <span className="font-medium text-gray-800">{loss.productName}</span>
              <span className="text-gray-500"> — {loss.quantity} × {REASON_LABELS[loss.reason]}</span>
              <span className="text-gray-400 text-xs ml-2">
                {loss.lossDate.toLocaleDateString()}
                {loss.recordedByName ? ` · ${loss.recordedByName}` : ''}
                {loss.notes ? ` · "${loss.notes}"` : ''}
              </span>
            </div>
            <div className="flex items-center gap-3 flex-shrink-0 ml-3">
              <span className="text-gray-600">${((loss.unitCost ?? 0) * loss.quantity).toFixed(2)}</span>
              <button
                onClick={() => handleUndo(loss)}
                className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-red-600 transition-colors"
                title="Undo this loss — quantity returns to inventory"
              >
                <Undo2 className="w-3.5 h-3.5" />
                Undo
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default LossReport;
