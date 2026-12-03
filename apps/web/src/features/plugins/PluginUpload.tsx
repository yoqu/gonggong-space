import type { PluginListDto, SkillFile } from '@gonggong/protocol'
import { useRef, useState } from 'react'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { Button, Dialog, DropZone, Presence, toast } from '../../ui'
import { FolderInput, SkillEditorDialog } from '../config/SkillLayer'
import { folderSkillFiles, mdSkillFiles, zipSkillFiles } from '../config/skillFiles'

/**
 * 上传: a plugin package or a skill, as a folder, a zip or a lone SKILL.md, or a skill written here. The server tells
 * plugins from skills; the first upload is on at once.
 */
export function PluginUploadDialog({
  base,
  onClose,
  onDone,
}: {
  /** `/groups/:id` or `/teams/:id`. */
  base: string
  onClose: () => void
  onDone: () => void
}) {
  const folder = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [writing, setWriting] = useState(false)
  const upload = async (read: Promise<SkillFile[]>) => {
    setBusy(true)
    setError('')
    try {
      const files = await read
      if (!files.length) throw new Error(t('没有读到文件'))
      await api.post<PluginListDto>(`${base}/plugin-list`, { files })
      toast({ type: 'success', message: t('已上传，下一轮任务生效') })
      onDone()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const pick = (files: File[]) => {
    const f = files[0]
    if (f) void upload(/\.zip$/i.test(f.name) ? zipSkillFiles(f) : mdSkillFiles(f))
  }
  return (
    <>
      <Dialog
        open={!writing}
        title={t('上传插件')}
        width={520}
        onClose={busy ? () => {} : onClose}
        footer={
          <>
            <Button disabled={busy} onClick={() => setWriting(true)}>
              {t('在线新建')}
            </Button>
            <span className="spacer" />
            <Button disabled={busy} onClick={() => folder.current?.click()}>
              {t('选择文件夹…')}
            </Button>
          </>
        }
      >
        <DropZone
          accept=".zip,.md,application/zip,text/markdown"
          title={t('把 zip 或 SKILL.md 拖到这里')}
          disabled={busy}
          files={error ? [{ name: t('上传失败'), error }] : []}
          onFiles={pick}
          aria-label={t('上传插件')}
        />
        <FolderInput
          inputRef={folder}
          label={t('选择文件夹')}
          onFiles={(fs) => void upload(folderSkillFiles(fs))}
        />
      </Dialog>
      <Presence>
        {writing ? (
          <SkillEditorDialog
            base={`${base}/skills`}
            skill={null}
            onClose={() => setWriting(false)}
            onSaved={onDone}
          />
        ) : null}
      </Presence>
    </>
  )
}
