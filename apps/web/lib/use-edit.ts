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
      // Large edits (select all at 100k) take seconds: say so if it isn't done quickly.
      let hideBusy = () => {};
      const busyTimer = setTimeout(() => {
        const n =
          'ids' in selection ? `${selection.ids.length.toLocaleString()} items` : 'the selection';
        hideBusy = toast({ message: `Updating ${n}…`, sticky: true });
      }, 500);
      const { data, error } = await (
        single
          ? api.PATCH('/api/items/{id}', {
              params: { path: { id: selection.ids[0]! } },
              body: request,
            })
          : api.POST('/api/edits', { body: { ...request, selection } })
      ).finally(() => {
        clearTimeout(busyTimer);
        hideBusy();
      });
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

  /**
   * Accepts a suggested tag for every selected photo that has it (ADR-0015, D15.3): one
   * ordinary tag edit, undoable from the toast.
   */
  const acceptSuggestion = useCallback(
    async (selection: Selection, tag: string) => {
      const { data, error } = await api.POST('/api/suggestions/accept', {
        body: { selection, tag },
      });
      if (error || !data) {
        toast({ message: errorMessage(error), tone: 'error' });
        return null;
      }
      refresh();
      const op = data.operation;
      if (op) {
        const n = data.affected;
        toast({
          message: `${op.summary} · ${n.toLocaleString()} item${n === 1 ? '' : 's'} with the suggestion`,
          action: { label: 'Undo', run: () => void undo(op.id) },
        });
      } else toast({ message: 'Already tagged' });
      return data;
    },
    [toast, refresh, undo],
  );

  return { edit, undo, acceptSuggestion };
}
