package com.picklight.devdata;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Random;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.picklight.domain.admin.AdminOperation;
import com.picklight.domain.comment.Comment;
import com.picklight.domain.post.Media;
import com.picklight.domain.post.Post;
import com.picklight.domain.post.PostStatus;
import com.picklight.domain.post.PostTag;
import com.picklight.domain.post.Tag;
import com.picklight.domain.user.User;
import com.picklight.repository.AdminOperationMapper;
import com.picklight.repository.CommentMapper;
import com.picklight.repository.MediaMapper;
import com.picklight.repository.PostMapper;
import com.picklight.repository.PostTagMapper;
import com.picklight.repository.TagMapper;
import com.picklight.repository.UserMapper;

/**
 * 开发/演示数据：表和空库时生成 60+ 账号、60+ 动态（其中两条正文相同）、若干评论与评分素材。
 *
 * <p>只在 dev profile 且 users 表为空时执行，重启不会重复灌数据。真实环境（mysql profile）
 * 不会加载本类，避免把演示账号写进线上库。
 * 默认账号：admin/admin123（管理员）、test-user/test1234（普通用户，用于验收禁用与删除）。
 */
@Component
@org.springframework.context.annotation.Profile("dev")
public class DevDataSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DevDataSeeder.class);

    private static final String[] BODIES = {
            "图书馆四楼靠窗的位置，下午的光刚好落在书上",
            "深大南门的晚霞，今天橙色特别浓",
            "食堂新出的那个窗口，排了二十分钟",
            "夜跑回来，操场边上的路灯一盏一盏亮起来",
            "随手拍了一张雨后的教学楼",
            "周末去了海边，风很大",
            "宿舍楼下的猫又胖了一圈",
            "今天的晚霞",
            "课间十分钟，走廊里全是人",
            "第一次用胶片机，颜色有点意外",
            "今天的晚霞",
            "实验室的窗对着荔枝林",
            "早餐摊的豆浆还是两块钱",
            "操场看台的台阶上坐了一会儿"
    };

    private static final String[] TAGS = { "校园", "晚霞", "夜景", "美食", "运动", "随手拍", "胶片", "海边" };
    private static final String[] COMMENTS = { "拍得不错", "这个地方我也常去", "光线很好", "下次一起去", "构图可以再压一点", "羡慕" };
    private static final String[] USER_STATUS = { "ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "DISABLED", "ACTIVE" };
    private static final String[] POST_STATUS = { "PUBLISHED", "PUBLISHED", "PUBLISHED", "PUBLISHED", "HIDDEN", "PUBLISHED" };

    private final UserMapper users;
    private final PostMapper posts;
    private final MediaMapper media;
    private final CommentMapper comments;
    private final TagMapper tags;
    private final PostTagMapper postTags;
    private final AdminOperationMapper operations;
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder();

    public DevDataSeeder(UserMapper users, PostMapper posts, MediaMapper media, CommentMapper comments,
            TagMapper tags, PostTagMapper postTags, AdminOperationMapper operations) {
        this.users = users;
        this.posts = posts;
        this.media = media;
        this.comments = comments;
        this.tags = tags;
        this.postTags = postTags;
        this.operations = operations;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        Long existing = users.selectCount(new QueryWrapper<>());
        if (existing != null && existing > 0) {
            return;
        }

        LocalDateTime now = LocalDateTime.now();
        String sharedPassword = encoder.encode("12345678");

        User admin = createUser("admin", encoder.encode("admin123"), User.ROLE_ADMIN, User.STATUS_ACTIVE, now.minusDays(30));
        createUser("test-user", encoder.encode("test1234"), User.ROLE_USER, User.STATUS_ACTIVE, now.minusDays(20));

        Random random = new Random(20261210L);
        List<User> members = new java.util.ArrayList<>();
        for (int i = 1; i <= 60; i += 1) {
            String status = USER_STATUS[random.nextInt(USER_STATUS.length)];
            members.add(createUser(String.format("member%02d", i), sharedPassword, User.ROLE_USER, status,
                    now.minusDays(60 - i)));
        }

        for (int i = 1; i <= 64; i += 1) {
            User author = members.get(random.nextInt(members.size()));
            Post post = new Post();
            post.setAuthorId(author.getId());
            post.setBody(BODIES[random.nextInt(BODIES.length)]);
            boolean video = i % 11 == 0;
            post.setMediaType(video ? "VIDEO" : "IMAGE");
            post.setStatus(PostStatus.valueOf(POST_STATUS[random.nextInt(POST_STATUS.length)]));
            LocalDateTime created = now.minusDays(30).plusMinutes(i * 37L);
            post.setCreatedAt(created);
            post.setUpdatedAt(created);
            posts.insert(post);

            if (video) {
                insertMedia(post.getId(), author.getId(), 0, "video/mp4", "seed/" + i + "-v.mp4");
            } else {
                int imageCount = 1 + random.nextInt(3);
                for (int m = 0; m < imageCount; m += 1) {
                    insertMedia(post.getId(), author.getId(), m, "image/jpeg", "seed/" + i + "-" + m + ".jpg");
                }
            }

            int commentCount = 1 + random.nextInt(3);
            for (int c = 0; c < commentCount; c += 1) {
                Comment comment = new Comment();
                comment.setPostId(post.getId());
                comment.setAuthorId(members.get(random.nextInt(members.size())).getId());
                comment.setBody(COMMENTS[random.nextInt(COMMENTS.length)]);
                comment.setStatus(Comment.STATUS_VISIBLE);
                comment.setCreatedAt(created.plusMinutes(5L * (c + 1)));
                comments.insert(comment);
            }

            // 标签：让同名作品也能区分开（同一条动态内去重，避免主键冲突）
            java.util.Set<String> chosenTags = new java.util.LinkedHashSet<>();
            chosenTags.add(TAGS[random.nextInt(TAGS.length)]);
            if (random.nextBoolean()) {
                chosenTags.add(TAGS[random.nextInt(TAGS.length)]);
            }
            for (String tagName : chosenTags) {
                attachTag(post.getId(), tagName);
            }

            // 预置为已下架的动态补一条处理记录，否则详情里查不到原因
            if (PostStatus.HIDDEN.name().equals(post.getStatus().name())) {
                AdminOperation op = new AdminOperation();
                op.setTargetType(AdminOperation.TARGET_POST);
                op.setTargetId(post.getId());
                op.setAction(AdminOperation.ACTION_HIDE);
                op.setReason("内容涉及他人隐私");
                op.setOperatorId(admin.getId());
                op.setOperatorName(admin.getUsername());
                op.setCreatedAt(created.plusDays(1));
                operations.insert(op);
            }
        }

        log.info("开发数据已生成：管理员 {}，用户 {} 个，动态 {} 条",
                admin.getUsername(), users.selectCount(new QueryWrapper<>()), posts.selectCount(new QueryWrapper<>()));
    }

    private User createUser(String username, String passwordHash, String role, String status, LocalDateTime createdAt) {
        User user = new User();
        user.setUsername(username);
        user.setPassword(passwordHash);
        user.setRole(role);
        user.setStatus(status);
        user.setCreatedAt(createdAt);
        user.setUpdatedAt(createdAt);
        users.insert(user);
        return user;
    }

    private void insertMedia(Long postId, Long uploaderId, int order, String mimeType, String storageKey) {
        Media item = new Media();
        item.setPostId(postId);
        item.setUploaderId(uploaderId);
        item.setMimeType(mimeType);
        item.setStorageKey(storageKey);
        item.setSizeBytes(1024L * (200 + order * 40));
        item.setSortOrder(order);
        media.insert(item);
    }

    private void attachTag(Long postId, String name) {
        Tag tag = tags.selectOne(new QueryWrapper<Tag>().eq("name", name));
        if (tag == null) {
            tag = new Tag();
            tag.setName(name);
            tags.insert(tag);
        }
        PostTag link = new PostTag();
        link.setPostId(postId);
        link.setTagId(tag.getId());
        postTags.insert(link);
    }
}
