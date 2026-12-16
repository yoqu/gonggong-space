import { useId, useState } from 'react'
import { t } from '../../i18n'
import { errorText } from '../../lib/api'
import { Alert, Dialog, Form, TextField, toast, useDiscardGuard } from '../../ui'
import { saveManualVersion } from './store'

/** Modal to save the current prototype state as a named manual milestone version. */
export function SaveVersionDialog({
  artifactId,
  sessionId,
  onSaved,
  onClose,
}: {
  artifactId: string
  sessionId: string
  onSaved: () => void
  onClose: () => void
}) {
  const formId = useId()
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const guard = useDiscardGuard(label.trim().length > 0 && !busy, onClose)

  const close = () => {
    if (!busy) guard.requestClose()
  }

  const submit = async () => {
    const trimmed = label.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setError('')
    try {
      await saveManualVersion(artifactId, trimmed, { sessionId })
      toast({ type: 'success', message: t('已保存版本「{name}」', { name: trimmed }) })
      onSaved()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog
        open
        title={t('保存版本')}
        width={400}
        closeOnBackdrop={false}
        onClose={close}
        actions={[
          { label: t('取消'), disabled: busy, onClick: close },
          {
            label: t('保存'),
            variant: 'primary',
            type: 'submit',
            form: formId,
            disabled: busy || !label.trim(),
            loading: busy,
          },
        ]}
      >
        <Form
          id={formId}
          onSubmit={() => {
            void submit()
          }}
        >
          <TextField
            label={t('版本名称')}
            value={label}
            maxLength={60}
            placeholder={t('例如：评审前定稿')}
            disabled={busy}
            data-autofocus
            onChange={(e) => {
              setLabel(e.target.value)
              if (error) setError('')
            }}
          />
          {error ? <Alert variant="error" description={error} /> : null}
        </Form>
      </Dialog>
      {guard.dialog}
    </>
  )
}
