SELECT calls AS "вызовов",
       round(total_exec_time::numeric) AS "всего, мс",
       round(mean_exec_time::numeric, 1) AS "среднее, мс",
       round((100 * total_exec_time / sum(total_exec_time) OVER ())::numeric, 1) AS "доля, %",
       left(
         regexp_replace(
           regexp_replace(query, '\s+', ' ', 'g'),
           '^SELECT .*? FROM ', 'SELECT … FROM '
         ),
         160
       ) AS "запрос"
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND query ~* '^\s*(select|insert|update|delete)'
  AND query !~ 'pg_stat_statements|information_schema'
ORDER BY total_exec_time DESC
LIMIT 10;
