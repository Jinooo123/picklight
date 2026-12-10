package com.picklight.repository;

import java.util.List;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.picklight.domain.comment.Comment;

@Mapper
public interface CommentMapper extends BaseMapper<Comment> {

    String COLUMNS = "id, post_id, author_id, body, status, created_at";

    @Select("SELECT " + COLUMNS + " FROM comments WHERE id = #{id}")
    Comment findById(@Param("id") long id);

    /** 逻辑删除：小程序端按 status 过滤，记录仍留在库里。 */
    @Update("UPDATE comments SET status = 'DELETED' WHERE id = #{id} AND status = 'VISIBLE'")
    int softDelete(@Param("id") long id);

    @Select("SELECT " + COLUMNS + " FROM comments WHERE post_id = #{postId} ORDER BY id ASC")
    List<Comment> findByPost(@Param("postId") long postId);
}
