export default {
  消息: 'Messages',
  运行: 'Runs',
  搜索: 'Search',
  '搜索会话、消息、文件、运行': 'Search conversations, messages, files and runs',
  'esc 关闭': 'esc to close',
  关闭搜索: 'Close search',
  取消: 'Cancel',
  最近: 'Recent',
  搜索失败: 'Search failed',
  重试: 'Retry',
  没有匹配的结果: 'No matching results',
  没有匹配的消息: 'No matching messages',
  搜索结果: 'Search results',
  '会话#conversations': 'Conversations',
  私聊: 'Direct',
  '文件搜索仅覆盖保留了改动详情的运行，过期运行的文件可在「运行」里按名称查找':
    'File search covers runs whose diffs are still kept; search expired runs under Runs',
  '去「运行」里搜': 'Search in Runs',
  // Must match the server's translation of the same note (apps/server/src/i18n/en.ts).
  '运行过程已过期，仅保留卡片摘要': 'Run details expired, only the card summary is kept',
} satisfies Record<string, string>
