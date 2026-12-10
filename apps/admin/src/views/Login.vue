<template>
  <div class="wrap">
    <el-card class="box">
      <h2>拾光圈 · 管理后台</h2>
      <el-form :model="form" label-position="top" @keyup.enter="onSubmit">
        <el-form-item label="用户名">
          <el-input v-model="form.username" placeholder="管理员账号" autocomplete="username" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input v-model="form.password" type="password" show-password placeholder="密码" autocomplete="current-password" />
        </el-form-item>
        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
        <el-button class="btn" type="primary" :loading="loading" @click="onSubmit">登录</el-button>
      </el-form>
    </el-card>
  </div>
</template>

<script setup>
import { reactive, ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import request from '../api/request'

const router = useRouter()
const route = useRoute()
const form = reactive({ username: '', password: '' })
const loading = ref(false)
const error = ref('')

async function onSubmit() {
  error.value = ''
  if (!form.username || !form.password) { error.value = '请输入用户名和密码'; return }
  loading.value = true
  try {
    // 真实登录：POST /api/v1/auth/login，返回 { code, data: { token, user } }
    const body = await request.post(
      '/auth/login',
      { username: form.username.trim(), password: form.password },
      { skipAuth: true, silent: true }
    )
    const data = body && body.code === 0 ? body.data : null
    if (!data || !data.token) {
      error.value = (body && body.message) || '登录失败，请检查账号密码'
      return
    }
    // 后台只允许管理员进入；普通账号即使登录成功也没有管理接口权限
    if (data.user && data.user.role !== 'ADMIN') {
      error.value = '该账号没有管理权限'
      return
    }
    localStorage.setItem('token', data.token)
    localStorage.setItem('adminUser', JSON.stringify(data.user || {}))
    router.replace(typeof route.query.redirect === 'string' ? route.query.redirect : '/dashboard')
  } catch (e) {
    error.value = e?.userMessage || e?.message || '登录失败，请稍后重试'
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; background: var(--el-bg-color-page); padding: 16px; box-sizing: border-box; }
.box { width: 380px; }
h2 { margin: 0 0 20px; font-size: var(--el-font-size-large); font-weight: 500; color: var(--el-color-primary); }
.btn { width: 100%; margin-top: 12px; }
</style>
