'use client';

import { errorMessage } from '@photos/api-client';
import type { EditRequest, EditResult, Selection } from '@photos/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useLibraryVersion, useToast } from '@/components/toasts';
import { api } from './browser-api';

/**
 * Applies an edit to one or many items through the edit service, refreshes what's shown, and
 * offers Undo in a toast (D3.4).
 */
export function useEdit() {
  const qc = useQueryClient();
  const toast = useToast();
  const { bump } = useLibraryVersion();

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['item'] });
    void qc.invalidateQueries({ queryKey: ['item-history'] });
    void qc.invalidateQueries({ queryKey: ['edits-recent'] });
    bump();
  }, [qc, bump]);

  const undo = useCallback(
    async (opId: string) => {
      const { error } = await api.POST('/api/edits/{id}/undo', { params: { path: { id: opId } } });
      if (error) toast({ message: errorMessage(error), tone: 'error' });
      else toast({ message: 'Undone' });
      refresh();
    },
    [toast, refresh],
  );

  const edit = useCallback(
    async (
      target: string[] | Selection,
      request: EditRequest,
      opts: { quiet?: boolean } = {},
    ): Promise<EditResult | null> => {
      const selection: Selection = Array.isArray(target) ? { ids: target } : target;
      const single = 'ids' in selection && selection.ids.length === 1;
      const { data, error } = single
        ? await api.PATCH('/api/items/{id}', {
            params: { path: { id: selection.ids[0]! } },
            body: request,
          })
        : await api.POST('/api/edits', { body: { ...request, selection } });
      if (error || !data) {
        toast({ message: errorMessage(error), tone: 'error' });
        return null;
      }
      refresh();
      const op = data.operation;
      if (op && (!opts.quiet || !single)) {
        const n = data.affected;
        toast({
          message: `${op.summary}${single ? '' : ` · ${n.toLocaleString()} item${n === 1 ? '' : 's'}`}${data.skipped ? ` · ${data.skipped} skipped` : ''}`,
          action: { label: 'Undo', run: () => void undo(op.id) },
        });
      } else if (!op && !single) {
        toast({ message: 'Nothing to change' });
      }
      return data;
    },
    [toast, refresh, undo],
  );

  return { edit, undo };
}
