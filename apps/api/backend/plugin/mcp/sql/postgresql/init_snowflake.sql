insert into sys_menu (id, title, name, path, sort, icon, type, perms, status, display, link, remark, parent_id, created_time, updated_time)
values
(2210000000000000016, 'MCP 接入', 'McpAccess', '/mcp', 9, 'mdi:connection', 0, null, 1, 1, '', null, null, now(), null),
(2210000000000000004, '调用日志', 'AiToolLog', '/mcp/tool-log', 3, 'mdi:history', 1, null, 1, 1, '', null, 2210000000000000016, now(), null),
(2210000000000000010, '查询', 'QueryAiToolLog', null, 0, null, 2, 'mcp:log:list,ai:log:list', 1, 0, '', null, 2210000000000000004, now(), null),
(2210000000000000012, 'MCP 查询', 'QueryAiMcpClient', null, 13, null, 2, 'mcp:client:list,ai:mcp:list', 1, 0, '', null, 2220000000000000002, now(), null),
(2210000000000000013, 'MCP 开通', 'AddAiMcpClient', null, 14, null, 2, 'mcp:client:add,ai:mcp:add', 1, 0, '', null, 2220000000000000002, now(), null),
(2210000000000000014, 'MCP 修改', 'EditAiMcpClient', null, 15, null, 2, 'mcp:client:edit,ai:mcp:edit', 1, 0, '', null, 2220000000000000002, now(), null),
(2210000000000000015, 'MCP 撤销', 'DeleteAiMcpClient', null, 16, null, 2, 'mcp:client:del,ai:mcp:del', 1, 0, '', null, 2220000000000000002, now(), null);
