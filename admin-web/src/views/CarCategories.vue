<template>
  <div>
    <el-card>
      <div class="toolbar">
        <el-select v-model="query.status" clearable placeholder="全部状态" style="width: 120px">
          <el-option label="上架" :value="1" />
          <el-option label="下架" :value="0" />
        </el-select>
        <el-button type="primary" @click="load">查询</el-button>
        <el-button type="success" @click="openForm()">新增分类</el-button>
      </div>

      <el-table :data="rows" v-loading="loading" stripe>
        <el-table-column prop="id" label="ID" width="80" />
        <el-table-column prop="name" label="分类名称" min-width="160" />
        <el-table-column label="排序" width="130">
          <template #default="{ row }">
            <el-input-number v-model="row.sort" :min="1" :max="10000" :step="1" size="small" controls-position="right"
              style="width: 110px" @change="saveSort(row)" />
          </template>
        </el-table-column>
        <el-table-column label="状态" width="120">
          <template #default="{ row }">
            <el-tag :type="row.status === 1 ? 'success' : 'info'">{{ row.status === 1 ? '上架' : '下架' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="更新时间" width="170">
          <template #default="{ row }">{{ formatDateTime(row.update_time) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openForm(row)">编辑</el-button>
            <el-button link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div class="tip">分类顺序即小程序首页 tab 顺序（「推荐」固定为第一个，展示全部车辆）；下架的分类不在小程序展示。</div>
    </el-card>

    <el-dialog v-model="formVisible" :title="form.id ? '编辑分类' : '新增分类'" width="420px">
      <el-form :model="form" label-width="90px">
        <el-form-item label="分类名称" required>
          <el-input v-model="form.name" maxlength="50" placeholder="如 跑车 / SUV / 轿车" />
        </el-form-item>
        <el-form-item label="排序值">
          <el-input-number v-model="form.sort" :min="1" :max="10000" :step="1" style="width: 100%" />
          <div class="tip">1~10000 的整数，越小越靠前</div>
        </el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="form.status">
            <el-radio :value="1">上架</el-radio>
            <el-radio :value="0">下架</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import api from '../api';
import { formatDateTime } from '../utils/format';

const loading = ref(false);
const saving = ref(false);
const rows = ref([]);
const query = reactive({ status: '' });

const formVisible = ref(false);
const form = reactive({ id: null, name: '', sort: 100, status: 1 });

async function load() {
  loading.value = true;
  try {
    const data = await api.get('/car-categories', { params: query });
    rows.value = data.list;
  } finally {
    loading.value = false;
  }
}

function openForm(row) {
  if (row) {
    Object.assign(form, { id: row.id, name: row.name, sort: Number(row.sort), status: Number(row.status) });
  } else {
    Object.assign(form, { id: null, name: '', sort: 100, status: 1 });
  }
  formVisible.value = true;
}

async function save() {
  const name = String(form.name || '').trim();
  if (!name) {
    ElMessage.warning('请填写分类名称');
    return;
  }
  saving.value = true;
  try {
    const payload = { name, sort: Number(form.sort), status: Number(form.status) };
    if (form.id) {
      await api.put(`/car-categories/${form.id}`, payload);
    } else {
      await api.post('/car-categories', payload);
    }
    ElMessage.success('保存成功');
    formVisible.value = false;
    load();
  } finally {
    saving.value = false;
  }
}

/** 排序值即时保存（只提交 sort，后端 updateCategory 按非空字段更新） */
async function saveSort(row) {
  try {
    await api.put(`/car-categories/${row.id}`, { name: row.name, sort: Number(row.sort), status: Number(row.status) });
    ElMessage.success('排序已保存');
  } catch (e) {
    ElMessage.error('排序保存失败');
  }
}

async function remove(row) {
  await ElMessageBox.confirm(`确定删除分类「${row.name}」？`, '删除确认', { type: 'warning' });
  await api.delete(`/car-categories/${row.id}`);
  ElMessage.success('已删除');
  load();
}

onMounted(load);
</script>

<style scoped>
.toolbar {
  display: flex;
  gap: 12px;
  margin-bottom: 16px;
}
.tip {
  margin-top: 10px;
  font-size: 12px;
  color: #909399;
  line-height: 1.5;
}
</style>
