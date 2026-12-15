import type { FeishuWebAppDto } from '@gonggong/protocol'
import { and, eq, isNotNull, ne } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { feishuApps } from '../../db/schema.js'
import { t } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { saveSysParams } from '../admin/params.js'
import { mainApp } from './apps.js'
import { CARD_CALLBACKS, type FeishuDevConfig, FeishuError, MAIN_EVENTS } from './client.js'
import { credsOf, type FeishuAppRow } from './gateway.js'
import { publicUrl } from './identity.js'

const NO_PUBLIC_URL = 'no_public_url'
/** Feishu modifies only apps created in its developer console (code 210021); others never succeed. */
const NOT_MODIFIABLE = 'not_modifiable'
const NOT_MODIFIABLE_CODE = 210021
/** A new app's first version awaits the Feishu admin's approval; its scopes (and so the dev config) work only after. */
const RETRY_MS = 60_000

export const configErrorText = (raw: string | null) =>
  raw === null
    ? null
    : raw === NO_PUBLIC_URL
      ? t('未设置对外地址，重定向 URL 需在飞书开发者后台手动添加')
      : raw === NOT_MODIFIABLE
        ? t(
            '该应用不是在飞书开发者后台创建的，无法自动配置；请在开发者后台手动配置长连接事件与回调、重定向 URL',
          )
        : t('自动配置失败：{reason}', { reason: raw })

/** The config call succeeded (only the redirect URL may be missing) once Feishu approved the first version. */
export const configReview = (raw: string | null) =>
  raw === null || raw === NO_PUBLIC_URL ? 'approved' : raw === NOT_MODIFIABLE ? 'unknown' : 'pending'

/**
 * For the main app, applies what scan-created apps cannot get through `addons`: long-connection events/callbacks
 * and the OAuth redirect URL. For bot apps (which omit `application:application:patch` so 1.0.0 auto-publishes
 * without admin review), probes `bot/v3/info` instead so readiness does not depend on L2 scopes.
 */
export async function configureApp(ctx: Ctx, row: FeishuAppRow) {
  let error: string | null = null
  try {
    if (row.kind === 'bot') {
      await ctx.feishu.api.verifyBot(credsOf(row))
    } else {
      const base = await publicUrl(ctx)
      const config: FeishuDevConfig = {
        websocket: { events: MAIN_EVENTS, callbacks: CARD_CALLBACKS },
        ...(base && { redirectUrls: [`${base}/api/auth/feishu/callback`] }),
      }
      if (!base) error = NO_PUBLIC_URL
      await ctx.feishu.api.configure(credsOf(row), config)
    }
  } catch (err) {
    if (!(err instanceof FeishuError)) throw err
    error = err.code === NOT_MODIFIABLE_CODE ? NOT_MODIFIABLE : err.message
  }
  const [saved] = await ctx.db
    .update(feishuApps)
    .set({ configError: error })
    .where(eq(feishuApps.id, row.id))
    .returning()
  return saved
}

/**
 * 飞书网页应用 on: the main app's 网页应用 is enabled (homepage = 对外地址) and a version submitted, then card links go
 * through it. An app Feishu will not modify is switched on all the same, for the admin to set up by hand.
 */
export async function setWebApp(ctx: Ctx, enabled: boolean, actorUserId: string): Promise<FeishuWebAppDto> {
  let manual = false
  if (enabled) {
    const main = (await mainApp(ctx)) ?? fail('invalid', '先配置主应用')
    const base = (await publicUrl(ctx)) ?? fail('invalid', '先保存对外地址')
    try {
      await ctx.feishu.api.enableWebApp(credsOf(main), base)
    } catch (err) {
      if (!(err instanceof FeishuError)) throw err
      if (err.code !== NOT_MODIFIABLE_CODE)
        fail('invalid', '开通网页应用失败：{reason}', { reason: err.message })
      manual = true
    }
  }
  const next = await saveSysParams(ctx, { feishuWebApp: enabled }, actorUserId)
  return { enabled: next.feishuWebApp, manual }
}

/** One pass over the apps whose dev config is still pending. */
export async function retryFeishuConfig(ctx: Ctx) {
  for (const row of await ctx.db
    .select()
    .from(feishuApps)
    .where(and(isNotNull(feishuApps.configError), ne(feishuApps.configError, NOT_MODIFIABLE))))
    await configureApp(ctx, row)
}

export function startFeishuConfigRetry(ctx: Ctx) {
  const timer = setInterval(() => {
    retryFeishuConfig(ctx).catch((err) => console.error('feishu config retry:', err))
  }, RETRY_MS)
  return async () => clearInterval(timer)
}
