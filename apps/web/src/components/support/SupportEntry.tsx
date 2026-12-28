import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { ActionError } from '../errors/ActionError';
import { Button } from '../ui2/Button';
import { Group, Row } from '../ui2/Group';
import { Sheet } from '../ui2/Sheet';

/** The same limit as support.write on the server */
const MAX_LENGTH = 2000;

/**
 * One quiet row that writes to the admins about this Need or this person. The server adds the link, so the message
 * always says what it is about. It changes nothing for the Need or the person.
 */
export function SupportEntry({ about }: { about: { kind: 'need' | 'person'; id: string } }) {
  const { t } = useTranslation();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const write = trpc.support.write.useMutation({ meta: { notifyOnError: false }, onSuccess: () => setMessage('') });
  const text = message.trim();

  return (
    <>
      <Group className="mt-6">
        <Row
          title={t('collection.writeSupport')}
          variant="link"
          onClick={() => {
            write.reset();
            setOpen(true);
          }}
        />
      </Group>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('collection.writeSupport')}
        description={t(about.kind === 'need' ? 'support.aboutNeed' : 'support.aboutPerson')}
        footer={write.isSuccess ? (
          <Button variant="secondary" className="col-span-2 w-full" onClick={() => setOpen(false)}>{t('common.close')}</Button>
        ) : (
          <Button
            className="col-span-2 w-full"
            loading={write.isPending}
            disabled={!text}
            onClick={() => write.mutate({ about, message: text })}
          >
            {t('chat.send')}
          </Button>
        )}
      >
        {write.isSuccess ? (
          <p role="status" className="text-body-s font-semibold text-care">{t('support.sent')}</p>
        ) : (
          <>
            <label className="block" htmlFor={fieldId}>
              <span className="mb-1.5 block text-label font-semibold text-ink-muted">{t('support.messageLabel')}</span>
              <textarea
                id={fieldId}
                value={message}
                maxLength={MAX_LENGTH}
                rows={5}
                onChange={(event) => setMessage(event.target.value)}
                className="so-field w-full resize-none rounded-lg border border-line bg-surface-2 px-3.5 py-3 text-body-s font-semibold text-ink outline-none placeholder:text-ink-subtle focus:border-care"
              />
            </label>
            <ActionError error={write.error} />
          </>
        )}
      </Sheet>
    </>
  );
}
