<template>
  <div
    ref="rootRef"
    class="sigma-text"
    :class="{ 'is-truncate': truncate, 'is-scrolling': isScrolling }"
    :style="rootStyle"
  >
    <span ref="mainRef" class="sigma-text-copy" :style="mainStyle">{{ text }}</span>
    <span v-if="isScrolling" ref="followRef" class="sigma-text-copy is-follow" aria-hidden="true">{{ text }}</span>
  </div>
</template>

<script setup>
// 矢量字体文本组件（Inter Variable + Noto Sans SC Variable）：
// 替代早期 Java2D 位图字形图集，保留与原有调用点一致的尺寸/对齐/省略号截断，
// scroll=true 时保留 8500ms 周期、前 40% 静止、easeInOutQuad 缓动及淡出跟随副本的跑马灯。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const MARQUEE_CYCLE_MS = 8500;
const MARQUEE_EXTRA_SHIFT = 50;
const MARQUEE_FADE = 0.75;

const props = defineProps({
  text: { type: String, default: '' },
  size: { type: Number, default: 14 },
  // 保留兼容 prop（light / sans 统一使用矢量 --jello-font-ui）
  family: { type: String, default: 'light' },
  boxWidth: { type: Number, default: 0 },
  boxHeight: { type: Number, default: 0 },
  fluid: { type: Boolean, default: false },
  truncate: { type: Boolean, default: false },
  align: { type: String, default: 'left' },
  color: { type: String, default: '#fefefe' },
  alpha: { type: Number, default: 1 },
  scroll: { type: Boolean, default: false },
  phase: { type: Number, default: 0 }
});

const rootRef = ref(null);
const mainRef = ref(null);
const followRef = ref(null);
const measuredWidth = ref(0);
const isScrolling = ref(false);

const rootStyle = computed(() => ({
  width: props.fluid ? '100%' : (props.boxWidth ? `${props.boxWidth}px` : 'auto'),
  height: props.boxHeight ? `${props.boxHeight}px` : 'auto',
  fontSize: `${props.size}px`,
  lineHeight: props.boxHeight ? `${props.boxHeight}px` : '1.35',
  color: props.color,
  opacity: props.alpha,
  textAlign: isScrolling.value ? 'left' : props.align
}));

const mainStyle = computed(() => (
  isScrolling.value ? { position: 'absolute', left: 0, top: 0 } : undefined
));

const effectiveWidth = () => props.boxWidth || measuredWidth.value || 0;

let rafId = null;
let resizeObserver = null;
let disposed = false;
let marqueeTextWidth = 0;

const stopMarquee = () => {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (mainRef.value) {
    mainRef.value.style.transform = '';
    mainRef.value.style.opacity = '';
  }
};

// QuadraticEasing.easeInOutQuad(progress, 0, 1, 1)
const easeInOutQuad = (t, b = 0, c = 1, d = 1) => {
  let ratio = t / (d / 2);
  if (ratio < 1) return (c / 2) * ratio * ratio + b;
  ratio -= 1;
  return (-c / 2) * (ratio * (ratio - 2) - 1) + b;
};

const tickMarquee = () => {
  if (disposed || !isScrolling.value || !mainRef.value) return;
  const boxW = effectiveWidth();
  const visible = Math.min(boxW, marqueeTextWidth);
  const baseX = Math.floor((boxW - visible) / 2);

  let progress = (((Date.now() + props.phase) % MARQUEE_CYCLE_MS) + MARQUEE_CYCLE_MS) % MARQUEE_CYCLE_MS;
  progress /= MARQUEE_CYCLE_MS;
  if (progress < 0.4) progress = 0;
  else progress = (progress - 0.4) * (1 / 0.6);
  const eased = easeInOutQuad(progress, 0, 1, 1);

  const shift = marqueeTextWidth * eased;
  mainRef.value.style.transform = `translate3d(${(baseX - shift - MARQUEE_EXTRA_SHIFT * eased).toFixed(2)}px, 0, 0)`;
  mainRef.value.style.opacity = String(Math.min(1, Math.max(0, 1 - eased * MARQUEE_FADE)));

  if (followRef.value) {
    if (eased > 0) {
      followRef.value.style.visibility = 'visible';
      followRef.value.style.transform = `translate3d(${(baseX - shift + marqueeTextWidth).toFixed(2)}px, 0, 0)`;
    } else {
      followRef.value.style.visibility = 'hidden';
    }
  }
  rafId = requestAnimationFrame(tickMarquee);
};

const syncLayout = async () => {
  stopMarquee();
  const shouldCheckScroll = props.scroll && !props.truncate && !!props.text;
  if (!shouldCheckScroll) {
    isScrolling.value = false;
    return;
  }
  // 测量前先让主副本回到自然 inline 宽度
  isScrolling.value = false;
  await nextTick();
  if (disposed || !mainRef.value) return;
  const boxW = effectiveWidth();
  const textWidth = Math.ceil(mainRef.value.getBoundingClientRect().width || mainRef.value.scrollWidth || 0);
  if (boxW > 0 && textWidth > boxW + 0.5) {
    marqueeTextWidth = textWidth;
    isScrolling.value = true;
    await nextTick();
    if (disposed) return;
    tickMarquee();
  }
};

const onFontsDone = () => {
  if (!disposed) void syncLayout();
};

onMounted(() => {
  if (props.fluid && typeof ResizeObserver !== 'undefined' && rootRef.value) {
    resizeObserver = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect?.width || 0);
      if (width > 0 && width !== measuredWidth.value) {
        measuredWidth.value = width;
        void syncLayout();
      }
    });
    resizeObserver.observe(rootRef.value);
  }
  void syncLayout();
  if (typeof document !== 'undefined' && document.fonts) {
    document.fonts.ready?.then?.(onFontsDone);
    document.fonts.addEventListener?.('loadingdone', onFontsDone);
  }
});

watch(
  () => [props.text, props.size, props.boxWidth, props.boxHeight, props.truncate, props.scroll, props.phase, props.fluid, props.family],
  () => { void syncLayout(); }
);

onBeforeUnmount(() => {
  disposed = true;
  stopMarquee();
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (typeof document !== 'undefined' && document.fonts) {
    document.fonts.removeEventListener?.('loadingdone', onFontsDone);
  }
});
</script>

<style scoped>
.sigma-text {
  position: relative;
  display: block;
  font-family: var(--jello-font-ui);
  font-weight: var(--jello-font-weight, 300);
  white-space: nowrap;
  overflow: hidden;
  pointer-events: none;
  -webkit-font-smoothing: antialiased;
}

.sigma-text.is-truncate {
  text-overflow: ellipsis;
}

.sigma-text-copy {
  display: inline-block;
  white-space: nowrap;
}

.sigma-text.is-truncate .sigma-text-copy {
  display: inline;
}

.sigma-text-copy.is-follow {
  position: absolute;
  left: 0;
  top: 0;
  visibility: hidden;
}
</style>
