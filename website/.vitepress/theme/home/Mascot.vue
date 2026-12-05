<script setup lang="ts">
// Port of apps/web/src/ui/mascot.tsx (IP 2.0 matte gumdrop 共字君); shares mascot.css.
import { useId } from 'vue'
import '../../../../apps/web/src/ui/mascot.css'

withDefaults(defineProps<{ action?: string; size?: number }>(), { action: 'idle', size: 120 })

const uid = useId()
const clipId = `${uid}-mc`
const glowId = `${uid}-mg`
const shadeId = `${uid}-ms`

const INK = 'var(--brand-ink)'
const EDGE = 'rgba(16,32,58,.14)'
const EYES = [51, 69]
const GUMDROP_D =
  'M36 100L84 100Q90 100 90 91.3C91.2 62.8 81.6 38 60 38C38.4 38 28.8 62.8 30 91.3Q30 100 36 100Z'
const GONG_MARK = [
  'M7 3h3v13H7zM14 3h3v13h-3z',
  'M3 6.4h18v3H3zM2 13.6h20v3H2z',
  'M7.6 18h2.8l-3.1 4.8H4.5zM13.6 18h2.8l3.1 4.8h-2.8z',
]
const CONFETTI: [number, number, string][] = [
  [-34, -26, 'var(--system-blue)'],
  [30, -34, 'var(--system-teal)'],
  [-42, 6, 'var(--system-orange)'],
  [42, -4, 'var(--system-green)'],
  [-16, -42, 'var(--system-pink, #FF8FB1)'],
  [18, -46, 'var(--system-blue)'],
  [44, 22, 'var(--system-orange)'],
  [-44, 24, 'var(--system-teal)'],
]
const CODE = [
  ['{ }', 40, 0, 'var(--system-blue)'],
  ['</>', 60, -0.6, 'var(--system-teal)'],
  ['01', 80, -1.2, 'var(--system-orange)'],
] as const
const origin = (ox: number, oy: number, rest: number) => ({
  transformOrigin: `${ox}px ${oy}px`,
  '--rest': `${rest}deg`,
})
</script>

<template>
  <svg class="ui-mascot" :data-action="action" :width="size" :height="size" viewBox="0 0 120 120" aria-hidden="true">
    <defs>
      <clipPath :id="clipId"><path :d="GUMDROP_D" /></clipPath>
      <radialGradient :id="glowId" cx="36%" cy="28%" r="60%">
        <stop offset="0" stop-color="#ffffff" stop-opacity=".2" />
        <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
      <radialGradient :id="shadeId" cx="82%" cy="76%" r="72%">
        <stop offset="0" stop-color="#10203a" stop-opacity=".16" />
        <stop offset=".6" stop-color="#10203a" stop-opacity=".05" />
        <stop offset="1" stop-color="#10203a" stop-opacity="0" />
      </radialGradient>
    </defs>
    <ellipse class="ui-mascot__shadow" cx="60" cy="108.5" rx="26" ry="3.2" />
    <g class="ui-mascot__fig">
      <g class="ui-mascot__bob" fill="var(--brand-blue)">
        <g class="ui-mascot__la" :style="origin(36, 72, 72)">
          <path d="M36 72L21 77" fill="none" stroke="var(--brand-blue)" stroke-width="10.2" stroke-linecap="round" />
          <circle cx="24" cy="74.3" r="3" fill="#fff" :stroke="EDGE" stroke-width="2.2" />
          <circle cx="19.5" cy="77.2" r="6.7" fill="#fff" :stroke="EDGE" stroke-width="2.2" />
          <circle cx="24" cy="74.3" r="3" fill="#fff" />
          <circle cx="19.5" cy="77.2" r="6.7" fill="#fff" />
          <ellipse cx="19.5" cy="79.8" rx="4.2" ry="1.8" fill="rgba(16,32,58,.07)" />
        </g>
        <g class="ui-mascot__ra" :style="origin(84, 72, -72)">
          <path d="M84 72L99 77" fill="none" stroke="var(--brand-blue)" stroke-width="10.2" stroke-linecap="round" />
          <circle cx="96" cy="74.3" r="3" fill="#fff" :stroke="EDGE" stroke-width="2.2" />
          <circle cx="100.5" cy="77.2" r="6.7" fill="#fff" :stroke="EDGE" stroke-width="2.2" />
          <circle cx="96" cy="74.3" r="3" fill="#fff" />
          <circle cx="100.5" cy="77.2" r="6.7" fill="#fff" />
          <ellipse cx="100.5" cy="79.8" rx="4.2" ry="1.8" fill="rgba(16,32,58,.07)" />
        </g>
        <path :d="GUMDROP_D" fill="var(--brand-blue)" />
        <g :clip-path="`url(#${clipId})`">
          <rect x="26" y="34" width="68" height="70" :fill="`url(#${glowId})`" />
          <rect x="26" y="34" width="68" height="70" :fill="`url(#${shadeId})`" />
          <ellipse cx="60" cy="101.2" rx="28" ry="4.6" fill="rgba(16,32,58,.1)" />
        </g>
        <path :d="GUMDROP_D" fill="none" stroke="rgba(16,32,58,.11)" stroke-width="1.2" />
        <g transform="translate(48.6 67.5) scale(.95)" fill="#fff" fill-rule="evenodd">
          <path v-for="d in GONG_MARK" :key="d" :d="d" />
        </g>
        <g class="ui-mascot__eyes ui-mascot__eyes--open" :fill="INK">
          <g v-for="x in EYES" :key="x">
            <circle class="ui-mascot__eye" :cx="x" cy="55.5" r="2.9" />
            <circle :cx="x - 0.85" cy="54.5" r="0.82" fill="rgba(255,255,255,.78)" />
          </g>
        </g>
        <g fill="none" :stroke="INK" stroke-width="2.1" stroke-linecap="round">
          <g class="ui-mascot__eyes ui-mascot__eyes--happy">
            <path v-for="x in EYES" :key="x" :d="`M${x - 3} 56.5q3-4.6 6 0`" />
          </g>
          <g class="ui-mascot__eyes ui-mascot__eyes--closed">
            <path v-for="x in EYES" :key="x" :d="`M${x - 3} 55.5q3 3.4 6 0`" />
          </g>
          <g class="ui-mascot__eyes ui-mascot__eyes--x">
            <path v-for="x in EYES" :key="x" :d="`M${x - 2.4} 53.2l4.8 4.8m0-4.8-4.8 4.8`" />
          </g>
          <path class="ui-mascot__mouth ui-mascot__mouth--smile" d="M56.6 61.1q3.4 2.7 6.8 0" stroke-width="1.9" />
          <path class="ui-mascot__mouth ui-mascot__mouth--wobble" d="M55.6 62.2l2.2-1.4 2.2 1.4 2.2-1.4 2.2 1.4" stroke-width="1.6" />
        </g>
        <path class="ui-mascot__mouth ui-mascot__mouth--open" d="M56.2 60.4h7.6a3.8 3.8 0 0 1-7.6 0Z" :fill="INK" />
        <ellipse cx="44" cy="59.8" rx="4.4" ry="2.9" fill="rgba(255,122,148,.24)" />
        <ellipse cx="44" cy="59.8" rx="2.9" ry="1.9" fill="rgba(255,122,148,.42)" />
        <ellipse cx="76" cy="59.8" rx="4.4" ry="2.9" fill="rgba(255,122,148,.24)" />
        <ellipse cx="76" cy="59.8" rx="2.9" ry="1.9" fill="rgba(255,122,148,.42)" />
        <g class="ui-mascot__lf" :style="origin(48, 96, 8)">
          <ellipse cx="48" cy="101.6" rx="10.5" ry="5.3" fill="#fff" :stroke="EDGE" stroke-width="1.1" />
          <ellipse cx="48" cy="103.5" rx="7.6" ry="1.8" fill="rgba(16,32,58,.08)" />
        </g>
        <g class="ui-mascot__rf" :style="origin(72, 96, -8)">
          <ellipse cx="72" cy="101.6" rx="10.5" ry="5.3" fill="#fff" :stroke="EDGE" stroke-width="1.1" />
          <ellipse cx="72" cy="103.5" rx="7.6" ry="1.8" fill="rgba(16,32,58,.08)" />
        </g>
        <g class="ui-mascot__dot">
          <circle cx="60" cy="24" r="9.6" fill="rgba(255,178,36,.16)" />
          <circle cx="60" cy="24" r="7.2" fill="rgba(255,178,36,.28)" />
          <circle class="ui-mascot__lamp" cx="60" cy="24" r="4.9" fill="var(--brand-amber)" />
          <circle cx="58.5" cy="22.5" r="1.6" fill="#ffe49c" opacity=".82" />
        </g>
      </g>
    </g>
    <g class="ui-mascot__prop ui-mascot__prop--think">
      <circle class="ui-mascot__bubble" cx="82" cy="27" r="2.2" />
      <circle class="ui-mascot__bubble" cx="86.5" cy="21.5" r="3.2" />
      <rect class="ui-mascot__bubble" x="84" y="2" width="32" height="18" rx="9" />
      <circle v-for="(x, i) in [93, 100, 107]" :key="x" class="ui-mascot__fx" :cx="x" cy="11" r="2.1" fill="var(--system-blue)" :style="{ '--dd': `${i * 0.15}s` }" />
    </g>
    <g class="ui-mascot__prop ui-mascot__prop--type">
      <rect class="ui-mascot__laptop" x="34" y="78" width="52" height="28" rx="5" />
      <circle class="ui-mascot__glow" cx="60" cy="92" r="6" fill="var(--brand-amber)" />
      <rect class="ui-mascot__laptop-base" x="28" y="104" width="64" height="5" rx="2.5" />
      <text v-for="[t, x, d, c] in CODE" :key="t" class="ui-mascot__fx ui-mascot__code" :x="x" y="76" text-anchor="middle" :fill="c" :style="{ '--dd': `${d}s` }">{{ t }}</text>
    </g>
    <g class="ui-mascot__prop ui-mascot__prop--done">
      <component
        :is="i % 2 ? 'path' : 'rect'"
        v-for="([x, y, c], i) in CONFETTI"
        :key="`${x}${y}`"
        class="ui-mascot__fx"
        v-bind="i % 2 ? { d: 'M60 38 63 41 60 44 57 41Z' } : { x: 58.5, y: 38, width: 3, height: 6, rx: 1 }"
        :fill="c"
        :style="{ '--x': `${x}px`, '--y': `${y}px`, '--dd': `${-i * 0.06}s` }"
      />
    </g>
  </svg>
</template>
