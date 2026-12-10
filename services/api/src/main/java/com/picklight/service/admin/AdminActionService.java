package com.picklight.service.admin;

import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.picklight.common.BizException;
import com.picklight.common.ErrorCode;
import com.picklight.domain.admin.AdminOperation;
import com.picklight.domain.comment.Comment;
import com.picklight.domain.user.User;
import com.picklight.dto.AdminPostRow;
import com.picklight.repository.AdminOperationMapper;
import com.picklight.repository.AdminPostMapper;
import com.picklight.repository.CommentMapper;
import com.picklight.repository.UserMapper;

/** 管理端写操作：内容上下架/删除、账号禁用/恢复/删除、删除评论，统一写操作留痕。 */
@Service
public class AdminActionService {

    private static final Set<String> POST_STATUS = Set.of("PUBLISHED", "HIDDEN", "DELETED");
    private static final Set<String> USER_STATUS = Set.of("ACTIVE", "DISABLED", "DELETED");

    private final AdminPostMapper posts;
    private final UserMapper users;
    private final CommentMapper comments;
    private final AdminOperationMapper operations;

    public AdminActionService(AdminPostMapper posts, UserMapper users, CommentMapper comments,
            AdminOperationMapper operations) {
        this.posts = posts;
        this.users = users;
        this.comments = comments;
        this.operations = operations;
    }

    @Transactional
    public Map<String, Object> changePostStatus(long postId, String status, String reason, User operator) {
        if (status == null || !POST_STATUS.contains(status)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "作品状态只能是 PUBLISHED / HIDDEN / DELETED");
        }
        if ("HIDDEN".equals(status) && (reason == null || reason.isBlank())) {
            throw new BizException(ErrorCode.BAD_REQUEST, "下架必须填写原因");
        }

        AdminPostRow row = posts.findRow(postId);
        if (row == null) {
            throw new BizException(ErrorCode.NOT_FOUND);
        }

        posts.updateStatus(postId, status, LocalDateTime.now());

        String action = switch (status) {
            case "HIDDEN" -> AdminOperation.ACTION_HIDE;
            case "DELETED" -> AdminOperation.ACTION_DELETE;
            default -> AdminOperation.ACTION_RESTORE;
        };
        record(AdminOperation.TARGET_POST, postId, action, reason, operator);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", postId);
        result.put("status", status);
        return result;
    }

    @Transactional
    public Map<String, Object> changeUserStatus(long userId, String status, User operator) {
        if (status == null || !USER_STATUS.contains(status)) {
            throw new BizException(ErrorCode.BAD_REQUEST, "账号状态只能是 ACTIVE / DISABLED / DELETED");
        }

        User target = users.selectById(userId);
        if (target == null) {
            throw new BizException(ErrorCode.NOT_FOUND);
        }
        if (target.isAdmin()) {
            // 管理员不能禁用/删除管理员，避免把后台锁死
            throw new BizException(ErrorCode.FORBIDDEN, "不能对管理员账号执行该操作");
        }

        target.setStatus(status);
        target.setUpdatedAt(LocalDateTime.now());
        users.updateById(target);

        String action = switch (status) {
            case "ACTIVE" -> AdminOperation.ACTION_ENABLE;
            case "DISABLED" -> AdminOperation.ACTION_DISABLE;
            default -> AdminOperation.ACTION_DELETE;
        };
        String reason = switch (status) {
            case "ACTIVE" -> "恢复账号";
            case "DISABLED" -> "禁用账号";
            default -> "逻辑删除账号";
        };
        record(AdminOperation.TARGET_USER, userId, action, reason, operator);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", userId);
        result.put("username", target.getUsername());
        result.put("status", status);
        return result;
    }

    @Transactional
    public void deleteComment(long commentId, User operator) {
        Comment comment = comments.findById(commentId);
        if (comment == null) {
            throw new BizException(ErrorCode.NOT_FOUND);
        }
        comments.softDelete(commentId);
        record(AdminOperation.TARGET_COMMENT, commentId, AdminOperation.ACTION_DELETE, "删除违规评论", operator);
    }

    private void record(String targetType, long targetId, String action, String reason, User operator) {
        AdminOperation op = new AdminOperation();
        op.setTargetType(targetType);
        op.setTargetId(targetId);
        op.setAction(action);
        op.setReason(reason);
        op.setOperatorId(operator.getId());
        op.setOperatorName(operator.getUsername());
        op.setCreatedAt(LocalDateTime.now());
        operations.insert(op);
    }
}
