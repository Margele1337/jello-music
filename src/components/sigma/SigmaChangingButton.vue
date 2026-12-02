<template>
  <button
    type="button"
    class="sigma-changing-button"
    :title="modeLabel"
    :aria-label="modeLabel"
    @click="$emit('click')"
  >
    <!-- A2 · 方头直线 + 实心锐角小三角（与底栏 ◀◀ ❚❚ ▶▶ 及右侧 ≡/+ 统一） -->
    <svg v-if="currentType === 3" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M2.5 5.5H6l7.5 9h2" stroke="currentColor" stroke-width="1.75" stroke-linecap="butt" stroke-linejoin="round" />
      <polygon points="15,11.8 18.8,14.5 15,17.2" fill="currentColor" />
      <path d="M2.5 14.5H6l2.2-2.7M11.8 8.2 13.5 5.5h2" stroke="currentColor" stroke-width="1.75" stroke-linecap="butt" stroke-linejoin="round" />
      <polygon points="15,2.8 18.8,5.5 15,8.2" fill="currentColor" />
    </svg>
    <svg v-else width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M3 6h11.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="butt" />
      <polygon points="14,3 18,6 14,9" fill="currentColor" />
      <path d="M17 14H5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="butt" />
      <polygon points="6,11 2,14 6,17" fill="currentColor" />
      <path
        v-if="currentType === 2"
        d="M9.4 9.1 10.6 8.3V12"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
</template>

<script setup>
// 播放模式图标（A2 方头直线 + 实心锐角小三角，仅三态）：
// 1=列表循环 / 2=单曲循环 / 3=随机播放，1:1 对齐 20x20 像素格。
import { computed } from 'vue';

const MODE_LABELS = {
  1: '列表循环',
  2: '单曲循环',
  3: '随机播放'
};

const props = defineProps({
  type: { type: Number, default: 1 }
});

defineEmits(['click']);

const currentType = computed(() => (MODE_LABELS[props.type] ? props.type : 1));
const modeLabel = computed(() => MODE_LABELS[currentType.value]);
</script>

<style scoped>
.sigma-changing-button {
  position: absolute;
  width: 27px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  color: #fefefe;
  opacity: 0.55;
  cursor: pointer;
  transition: opacity 0.2s ease;
}

.sigma-changing-button:hover {
  opacity: 0.85;
}
</style>
