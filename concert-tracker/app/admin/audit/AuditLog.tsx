'use client';

import { useState, useEffect } from 'react';
import { X } from 'lucide-react';

import Waiting from '@/app/components/Waiting';
interface AuditLogEntry {
  id: number;
  /** Null: they are deleted. */
  userId: number | null;
  username: string;
  key: string;
  oldValue: string | null;
  newValue: string;
  createdAt: number;
}

export default function AuditLog() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterKey, setFilterKey] = useState('');
  const [limit, setLimit] = useState(50);
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);

  useEffect(() => {
    // Every letter of the filter asks again: only the last answer counts.
    let current = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: String(limit) });
        if (filterKey) params.set('key', filterKey);
        const response = await fetch(`/api/settings/audit?${params}`);
        if (response.status === 403) {
          throw new Error('Access denied. Audit log is only available to administrators.');
        }
        if (!response.ok) throw new Error('Failed to fetch audit logs');
        const data = await response.json();
        if (current) setLogs(data.logs);
      } catch (err: any) {
        if (!current) return;
        console.error('Error fetching audit logs:', err);
        setError(err.message || 'Failed to load audit logs');
        setLogs([]);
      } finally {
        if (current) setLoading(false);
      }
    };
    load();
    return () => {
      current = false;
    };
  }, [filterKey, limit]);

  const formatDate = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleString();
  };

  const formatValue = (value: string | null) => {
    if (value === null) return <span className="text-gray-500 italic dark:text-gray-400">empty</span>;
    if (value === '') return <span className="text-gray-500 italic dark:text-gray-400">empty</span>;
    return value;
  };

  return (
    <div>
      {error && (
        <div className="mb-6 p-4 rounded-md bg-red-50 text-red-800 border border-red-200 dark:bg-red-950 dark:text-red-200 dark:border-red-800">
          {error}
        </div>
      )}

      <div className="bg-white rounded-lg shadow-md p-6 dark:bg-gray-800">
        {/* Filters */}
        <div className="mb-6 flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <label htmlFor="audit-key" className="block text-sm font-medium text-gray-700 mb-2 dark:text-gray-300">
              Filter by Setting Key
            </label>
            <input
              id="audit-key"
              type="text"
              value={filterKey}
              onChange={(e) => setFilterKey(e.target.value)}
              placeholder="e.g., FANART_API_KEY"
              className="w-full px-3 py-2 border border-gray-300 bg-white rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
            />
          </div>
          <div className="sm:w-48">
            <label htmlFor="audit-limit" className="block text-sm font-medium text-gray-700 mb-2 dark:text-gray-300">
              Show Last
            </label>
            <select
              id="audit-limit"
              value={limit}
              onChange={(e) => setLimit(parseInt(e.target.value))}
              className="w-full bg-white px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900 dark:bg-gray-700 dark:border-gray-600 dark:text-gray-100"
            >
              <option value="25">25 entries</option>
              <option value="50">50 entries</option>
              <option value="100">100 entries</option>
              <option value="200">200 entries</option>
            </select>
          </div>
        </div>

        {/* Audit Log Table */}
        {logs.length === 0 ? (
          <div className="text-center text-gray-600 py-8 dark:text-gray-400">
            {loading ? <Waiting className="justify-center">Loading audit logs…</Waiting> : filterKey ? 'No audit logs match your filter' : 'No audit logs found'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
              <thead className="bg-gray-50 dark:bg-gray-900/40">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                    Date & Time
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                    User
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                    Setting Key
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                    Old Value
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                    New Value
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200 dark:bg-gray-800 dark:divide-gray-700">
                {logs.map((log) => (
                  <tr 
                    key={log.id} 
                    onClick={() => setSelectedLog(log)}
                    className="hover:bg-gray-50 cursor-pointer transition-colors dark:hover:bg-gray-700/50"
                  >
                    <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                      {/* A button, so the keyboard can open the entry too; the click reaches the row. */}
                      <button type="button" className="text-left">
                        {formatDate(log.createdAt)}
                      </button>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                      {log.username}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-gray-900 dark:text-gray-100">
                      {log.key}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-600 max-w-xs truncate dark:text-gray-400">
                      {formatValue(log.oldValue)}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-900 max-w-xs truncate dark:text-gray-100">
                      {formatValue(log.newValue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 text-sm text-gray-500 dark:text-gray-400">
          Showing {logs.length} {logs.length === 1 ? 'entry' : 'entries'}
        </div>
      </div>

      {/* Modal for full log details */}
      {selectedLog && (
        <div 
          className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50"
          onClick={() => setSelectedLog(null)}
        >
          <div 
            className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                  Audit Log Details
                </h3>
                <button
                  onClick={() => setSelectedLog(null)}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 dark:text-gray-500"
                  aria-label="Close"
                >
                  <X aria-hidden="true" className="h-6 w-6 flex-none" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    Date & Time
                  </label>
                  <div className="text-gray-900 dark:text-gray-100 bg-gray-50 dark:bg-gray-700 p-3 rounded">
                    {formatDate(selectedLog.createdAt)}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    User
                  </label>
                  <div className="text-gray-900 dark:text-gray-100 bg-gray-50 dark:bg-gray-700 p-3 rounded">
                    {selectedLog.username} ({selectedLog.userId === null ? 'deleted' : `ID: ${selectedLog.userId}`})
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    Setting Key
                  </label>
                  <div className="text-gray-900 dark:text-gray-100 bg-gray-50 dark:bg-gray-700 p-3 rounded font-mono">
                    {selectedLog.key}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    Old Value
                  </label>
                  <div className="text-gray-900 dark:text-gray-100 bg-gray-50 dark:bg-gray-700 p-3 rounded whitespace-pre-wrap break-words font-mono text-sm">
                    {selectedLog.oldValue || <span className="text-gray-500 dark:text-gray-300 italic">empty</span>}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    New Value
                  </label>
                  <div className="text-gray-900 dark:text-gray-100 bg-gray-50 dark:bg-gray-700 p-3 rounded whitespace-pre-wrap break-words font-mono text-sm">
                    {selectedLog.newValue}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                    Entry ID
                  </label>
                  <div className="text-gray-900 dark:text-gray-100 bg-gray-50 dark:bg-gray-700 p-3 rounded font-mono text-sm">
                    #{selectedLog.id}
                  </div>
                </div>
              </div>

              <div className="mt-6 flex justify-end">
                <button
                  onClick={() => setSelectedLog(null)}
                  className="px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
