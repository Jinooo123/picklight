package com.picklight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.picklight.common.BizException;
import com.picklight.domain.admin.AdminOperation;
import com.picklight.domain.user.User;
import com.picklight.dto.AdminPostRow;
import com.picklight.repository.AdminOperationMapper;
import com.picklight.repository.AdminPostMapper;
import com.picklight.repository.CommentMapper;
import com.picklight.repository.UserMapper;
import com.picklight.service.admin.AdminActionService;

/**
 * 审核写操作的规则测试：下架必填原因、账号禁用与恢复在操作记录里的动作要能分开。
 */
@ExtendWith(MockitoExtension.class)
class AdminActionServiceTest {

    @Mock
    private AdminPostMapper posts;
    @Mock
    private UserMapper users;
    @Mock
    private CommentMapper comments;
    @Mock
    private AdminOperationMapper operations;

    @InjectMocks
    private AdminActionService service;

    private User admin() {
        User user = new User();
        user.setId(1L);
        user.setUsername("admin");
        user.setRole("ADMIN");
        user.setStatus("ACTIVE");
        return user;
    }

    private User member() {
        User user = new User();
        user.setId(2L);
        user.setUsername("test-user");
        user.setRole("USER");
        user.setStatus("ACTIVE");
        return user;
    }

    private AdminPostRow postRow(long id) {
        AdminPostRow row = new AdminPostRow();
        row.setId(id);
        row.setStatus("PUBLISHED");
        return row;
    }

    @Test
    void 下架不填原因会被拒绝且不写库() {
        assertThatThrownBy(() -> service.changePostStatus(5L, "HIDDEN", "  ", admin()))
                .isInstanceOf(BizException.class);

        verify(posts, never()).updateStatus(anyLong(), any(), any());
        verify(operations, never()).insert(any(AdminOperation.class));
    }

    @Test
    void 合法状态之外的值会被拒绝() {
        assertThatThrownBy(() -> service.changePostStatus(5L, "SUSPENDED", "原因", admin()))
                .isInstanceOf(BizException.class);
    }

    @Test
    void 下架写入原因与操作者() {
        when(posts.findRow(5L)).thenReturn(postRow(5L));

        service.changePostStatus(5L, "HIDDEN", "内容涉及他人隐私", admin());

        ArgumentCaptor<AdminOperation> captor = ArgumentCaptor.forClass(AdminOperation.class);
        verify(operations).insert(captor.capture());
        AdminOperation op = captor.getValue();
        assertThat(op.getAction()).isEqualTo(AdminOperation.ACTION_HIDE);
        assertThat(op.getTargetType()).isEqualTo(AdminOperation.TARGET_POST);
        assertThat(op.getTargetId()).isEqualTo(5L);
        assertThat(op.getReason()).isEqualTo("内容涉及他人隐私");
        assertThat(op.getOperatorName()).isEqualTo("admin");
    }

    @Test
    void 禁用与恢复记为不同动作而不是删除() {
        when(users.selectById(2L)).thenReturn(member());

        service.changeUserStatus(2L, "DISABLED", admin());

        ArgumentCaptor<AdminOperation> captor = ArgumentCaptor.forClass(AdminOperation.class);
        verify(operations).insert(captor.capture());
        assertThat(captor.getValue().getAction()).isEqualTo(AdminOperation.ACTION_DISABLE);
        assertThat(captor.getValue().getAction()).isNotEqualTo(AdminOperation.ACTION_DELETE);
    }

    @Test
    void 恢复账号记为启用动作() {
        User target = member();
        target.setStatus("DISABLED");
        when(users.selectById(2L)).thenReturn(target);

        service.changeUserStatus(2L, "ACTIVE", admin());

        ArgumentCaptor<AdminOperation> captor = ArgumentCaptor.forClass(AdminOperation.class);
        verify(operations).insert(captor.capture());
        assertThat(captor.getValue().getAction()).isEqualTo(AdminOperation.ACTION_ENABLE);
    }

    @Test
    void 不能对管理员账号执行禁用() {
        User target = admin();
        target.setId(9L);
        when(users.selectById(9L)).thenReturn(target);

        assertThatThrownBy(() -> service.changeUserStatus(9L, "DISABLED", admin()))
                .isInstanceOf(BizException.class);
        verify(operations, never()).insert(any(AdminOperation.class));
    }
}
