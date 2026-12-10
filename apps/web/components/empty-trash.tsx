'use client';

import { useCan } from '@/lib/role';

import { useState } from 'react';
import { useLibraryVersion, useToast } from './toasts';
import { useLibrary } from '@/lib/use-library';

/**
 * Empty trash (D4.6): the app never deletes originals. It downloads the list of files to
 * delete with other tools and marks those photos as waiting for deletion.
 */
function EmptyTrashButtonInner({ disabled }: { disabled: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const toast = useToast();
  const lib = useLibrary();
  const { bump } = useLibraryVersion();
  const run = async () => {
    setConfirming(false);
    const res = await fetch(lib.api('/trash/empty'), { method: 'POST' });
    if (!res.ok) {
      toast({ message: 'Could not prepare the list.', tone: 'error' });
      return;
    }
    const name =
      /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
      'trash-paths.txt';
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    toast({ message: `Downloaded ${name}` });
    bump();
  };
  if (confirming) {
    return (
      <span className="confirm small" role="alertdialog" aria-label="Empty trash">
        Download the list of files to delete from your drive? Nothing is deleted by the app; delete
        the files with your own tools, and the next scan marks them missing.
        <button type="button" onClick={run} data-testid="confirm-empty-trash">
          Download list
        </button>
        <button type="button" className="secondary" onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="secondary"
      disabled={disabled}
      onClick={() => setConfirming(true)}
      data-testid="empty-trash"
    >
      Empty trash…
    </button>
  );
}

/** Only for editors and up (ADR-0013, D13.1): other roles don't see it. */
export function EmptyTrashButton(props: React.ComponentProps<typeof EmptyTrashButtonInner>) {
  return useCan('editor') ? <EmptyTrashButtonInner {...props} /> : null;
}
