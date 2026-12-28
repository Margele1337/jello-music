<template>
  <div class="sigma-text-field">
    <input
      class="sigma-text-field-input"
      type="text"
      :value="modelValue"
      :placeholder="placeholder"
      spellcheck="false"
      @input="onInput"
      @keydown.enter="$emit('submit')"
    />
  </div>
</template>

<script setup>
// 对应 sigmarebase: gui/impl/jello/buttons/TextField.java
// 透明底，仅底部 2px 下划线；文字左对齐（padding-left: 4px），
// 使用矢量字体直接由原生 input 渲染（含光标、选区与输入法候选框）。
// 透明度保留原版状态：聚焦有内容 0.9 / 聚焦空占位 0.45 / 未聚焦 0.2。
defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '' }
});

const emit = defineEmits(['update:modelValue', 'submit']);

const onInput = (event) => {
  emit('update:modelValue', event.target.value);
};
</script>

<style scoped>
.sigma-text-field {
  position: absolute;
}

.sigma-text-field::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: rgba(254, 254, 254, 0.5);
  transition: background 0.15s linear;
}

.sigma-text-field:hover::after,
.sigma-text-field:focus-within::after {
  background: rgba(254, 254, 254, 1);
}

.sigma-text-field-input {
  position: relative;
  width: 100%;
  height: 100%;
  padding: 0 0 0 4px;
  background: transparent;
  border: none;
  outline: none;
  font-family: var(--jello-font-ui);
  font-size: 25px;
  font-weight: var(--jello-font-weight, 300);
  color: rgba(254, 254, 254, 0.2);
  text-align: left;
  caret-color: #fefefe;
  cursor: default;
  -webkit-font-smoothing: antialiased;
}

.sigma-text-field-input::placeholder {
  color: rgba(254, 254, 254, 0.2);
}

.sigma-text-field-input:focus {
  color: rgba(254, 254, 254, 0.9);
}

.sigma-text-field-input:focus::placeholder {
  color: rgba(254, 254, 254, 0.45);
}

.sigma-text-field-input::selection {
  background: rgba(254, 254, 254, 0.22);
}
</style>

<style>
/* 覆盖 App 全局输入框样式，还原 sigmarebase 的透明无边框下划线输入框 */
.sigma-text-field-input,
.sigma-text-field-input:focus {
  background-color: transparent !important;
  border: none !important;
  border-radius: 0 !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  box-shadow: none !important;
}
</style>
