package com.picklight.repository;

import java.time.LocalDateTime;
import java.util.List;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import com.picklight.dto.AdminDtos;
import com.picklight.dto.AdminPostRow;

/**
 * 管理端内容查询。刻意与面向用户端的 PostMapper 分开：
 * 管理端要能看到 HIDDEN/DELETED，且需要作者名与评论数聚合。
 */
@Mapper
public interface AdminPostMapper {

    String SELECT_ROW = """
            SELECT p.id, p.author_id, p.body, p.status, p.created_at, p.media_type,
                   u.username AS author_name,
                   (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id AND c.status = 'VISIBLE') AS comment_count
            FROM posts p LEFT JOIN users u ON u.id = p.author_id
            """;

    String WHERE = """
            <where>
              <if test="keyword != null and keyword != ''">
                AND (
                  LOWER(p.body) LIKE CONCAT('%', LOWER(#{keyword}), '%')
                  OR LOWER(u.username) LIKE CONCAT('%', LOWER(#{keyword}), '%')
                )
              </if>
              <if test="status != null and status != ''">
                AND p.status = #{status}
              </if>
            </where>
            """;

    @Select("<script>" + SELECT_ROW + WHERE
            + " ORDER BY p.id DESC LIMIT #{limit} OFFSET #{offset}</script>")
    List<AdminPostRow> page(@Param("keyword") String keyword, @Param("status") String status,
            @Param("limit") int limit, @Param("offset") int offset);

    @Select("<script>SELECT COUNT(*) FROM posts p LEFT JOIN users u ON u.id = p.author_id "
            + WHERE + "</script>")
    long countByFilter(@Param("keyword") String keyword, @Param("status") String status);

    @Select(SELECT_ROW + " WHERE p.id = #{id}")
    AdminPostRow findRow(@Param("id") long id);

    @Select("""
            <script>
            SELECT pt.post_id, t.name
            FROM post_tags pt JOIN tags t ON t.id = pt.tag_id
            WHERE pt.post_id IN
            <foreach collection="ids" item="id" open="(" separator="," close=")">#{id}</foreach>
            </script>
            """)
    List<AdminDtos.TagRow> tagsOf(@Param("ids") List<Long> ids);

    @Select("""
            <script>
            SELECT id, post_id, mime_type, storage_key, sort_order
            FROM media
            WHERE post_id IN
            <foreach collection="ids" item="id" open="(" separator="," close=")">#{id}</foreach>
            ORDER BY sort_order
            </script>
            """)
    List<AdminDtos.MediaRow> mediaOf(@Param("ids") List<Long> ids);

    @Select("""
            SELECT c.id, c.post_id, c.author_id, c.body, c.created_at, u.username AS author_name
            FROM comments c LEFT JOIN users u ON u.id = c.author_id
            WHERE c.post_id = #{postId} AND c.status = 'VISIBLE'
            ORDER BY c.id ASC
            """)
    List<AdminDtos.CommentRow> commentsOf(@Param("postId") long postId);

    @Update("UPDATE posts SET status = #{status}, updated_at = #{updatedAt} WHERE id = #{id}")
    int updateStatus(@Param("id") long id, @Param("status") String status,
            @Param("updatedAt") LocalDateTime updatedAt);

    @Select("SELECT COUNT(*) FROM ratings WHERE post_id = #{postId}")
    int ratingCount(@Param("postId") long postId);

    @Select("SELECT COALESCE(AVG(score), 0) FROM ratings WHERE post_id = #{postId}")
    double averageScore(@Param("postId") long postId);
}
