import { createRouter, createWebHistory } from 'vue-router';
import AdminLayout from '../layout/AdminLayout.vue';

const router = createRouter({
  history: createWebHistory('/admin/'),
  routes: [
    { path: '/login', component: () => import('../views/Login.vue'), meta: { public: true } },
    {
      path: '/',
      component: AdminLayout,
      redirect: '/dashboard',
      children: [
        { path: 'dashboard', component: () => import('../views/Dashboard.vue'), meta: { title: '概览' } },
        { path: 'orders', component: () => import('../views/Orders.vue'), meta: { title: '订单管理' } },
        { path: 'cars', component: () => import('../views/Cars.vue'), meta: { title: '车辆管理' } },
        { path: 'car-categories', component: () => import('../views/CarCategories.vue'), meta: { title: '车辆分类' } },
        { path: 'coupons', component: () => import('../views/Coupons.vue'), meta: { title: '优惠券管理' } },
        {
          path: 'coupons/:id/records',
          component: () => import('../views/CouponRecords.vue'),
          meta: { title: '领券记录' },
        },
        {
          path: 'pay-records',
          component: () => import('../views/PayRecords.vue'),
          meta: { title: '支付管理' },
        },
        { path: 'users', component: () => import('../views/Users.vue'), meta: { title: '用户管理' } },
        { path: 'crm', component: () => import('../views/UserCrm.vue'), meta: { title: '用户 CRM' } },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

// 路由守卫：未登录跳转 login
router.beforeEach((to) => {
  const token = localStorage.getItem('admin_token');
  if (!to.meta.public && !token) {
    return { path: '/login', query: { redirect: to.fullPath } };
  }
});

export default router;
