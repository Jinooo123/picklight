package com.picklight.repository;

import java.util.List;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.picklight.domain.admin.AdminOperation;

@Mapper
public interface AdminOperationMapper extends BaseMapper<AdminOperation> {

    String COLUMNS = "id, target_type, target_id, action, reason, operator_id, operator_name, created_at";

    @Select("SELECT " + COLUMNS
            + " FROM admin_operations WHERE target_type = #{targetType} AND target_id = #{targetId}"
            + " ORDER BY id DESC")
    List<AdminOperation> findByTarget(@Param("targetType") String targetType,
            @Param("targetId") long targetId);
}
