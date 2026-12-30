package cn.wfit.lab;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class Api {
    private final Store db;
    private final ObjectMapper mapper;
    private final FileBox files;
    public Api(Store db,ObjectMapper mapper,FileBox files){
        this.db=db;this.mapper=mapper;this.files=files;
    }

    @ExceptionHandler(Rules.Problem.class)
    ResponseEntity<Map<String,String>> problem(Rules.Problem e){
        return ResponseEntity.status(e.code).body(Map.of("message",e.getMessage()));
    }
    private Map<String,String> decode(String json){
        try{return mapper.readValue(json,new TypeReference<Map<String,String>>(){});}
        catch(JsonProcessingException e){throw new IllegalStateException("记录解析失败",e);}
    }
    private String encode(Object value){
        try{
            if(value instanceof Map<?,?> map){
                var copy=new LinkedHashMap<>(map);
                copy.remove("version");
                return mapper.writeValueAsString(copy);
            }
            return mapper.writeValueAsString(value);
        }catch(JsonProcessingException e){throw new IllegalStateException("记录写入失败",e);}
    }
    private String encodeResponse(Object value){
        try{return mapper.writeValueAsString(value);}
        catch(JsonProcessingException e){throw new IllegalStateException("幂等响应写入失败",e);}
    }
    // 原始 JSON 文本直接重放，避免 JSON 列规范化或字段顺序变化。
    private Rules.User user(Jwt principal){
        String name=principal.getSubject(),role=db.role(name);
        Rules.check(role!=null,401,"账号不可用");
        return new Rules.User(name,role);
    }
    private Rules rules(Jwt principal,List<String> rows){
        return new Rules(user(principal),rows.stream().map(this::decode).toList(),db::role);
    }
    private List<String> dependencies(String kind,Map<String,String> body){
        String lab=Objects.toString(body.get("lab"),"").strip();
        return switch(kind){
            case "labs" -> db.byKind("labs");
            case "stocks" -> db.stock(Objects.toString(body.get("name"),"").strip());
            case "bookings","courses","openings","devices","checks","repairs" -> db.byLab(lab);
            default -> List.of();
        };
    }
    private static String sha256Hex(String value){
        try{
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        }catch(Exception e){throw new IllegalStateException("互斥键摘要失败",e);}
    }
    private String hashRequest(Map<String,String> body){
        try{
            return sha256Hex(mapper.writeValueAsString(new TreeMap<>(body)));
        }catch(JsonProcessingException e){throw new IllegalStateException("请求摘要失败",e);}
    }

    /**
     * 幂等占位、业务写入和首次响应必须在同一个事务中提交。
     * 并发同键请求会在原子 upsert 上等待，随后直接重放首次响应，不再执行副作用。
     */
    private ResponseEntity<Object> write(Jwt principal,String method,String path,String key,
                                         Map<String,String> body,Supplier<ResponseEntity<Object>> work){
        String actor=principal.getSubject();
        // 所有写请求必须带幂等键：缺失时明确拒绝，避免无键重试产生重复副作用。
        String clean=key==null?"":key.strip();
        Rules.check(!clean.isEmpty() && clean.length()<=128,400,"请提供 1 至 128 个字符的 Idempotency-Key");
        String scope=method+" /"+path;
        String hash=hashRequest(body);
        db.reserveIdempotency(actor,scope,clean,hash);
        var saved=db.idempotency(actor,scope,clean);
        Rules.check(saved!=null && hash.equals(saved.get("request_hash")),409,"幂等键已用于不同请求");
        Object status=saved.get("status_code");
        if(status!=null){
            String json=(String)saved.get("response_json");
            if(json==null) return ResponseEntity.status(((Number)status).intValue()).build();
            return ResponseEntity.status(((Number)status).intValue())
                    .contentType(MediaType.APPLICATION_JSON).body(json);
        }
        // status 为空只可能是本事务刚插入的占位；其他事务的同键占位已由原子 upsert 串行等待。
        var response=work.get();
        db.completeIdempotency(actor,scope,clean,response.getStatusCode().value(),
                response.getBody()==null?null:encodeResponse(response.getBody()));
        return response;
    }
    private static ResponseEntity<Object> ok(Object body){return ResponseEntity.ok(body);}
    private void mutex(String key){
        if(key==null || key.isBlank()) return;
        db.lockMutex(key);
    }
    private static String mutexKey(String prefix,String value,boolean lowercase){
        if(value==null) return null;
        String clean=value.strip();
        if(clean.isEmpty()) return null;
        if(lowercase) clean=clean.toLowerCase(Locale.ROOT);
        // 固定长度摘要避免业务字段接近 4000 字时撑爆 lab_mutex.lock_key，且必须基于规范化后的值。
        return prefix+sha256Hex(clean);
    }
    private static String roomMutex(String lab){
        return mutexKey("room:",lab,true);
    }
    private void lockForCreate(String kind,Map<String,String> body){
        switch(kind){
            case "labs" -> mutex(mutexKey("lab-name:",body.get("lab"),true));
            case "stocks" -> mutex(mutexKey("stock-name:",body.get("name"),false));
            case "openings","bookings","courses","checks","repairs","devices" -> mutex(roomMutex(body.get("lab")));
            default -> { }
        }
    }
    private long expectedVersion(Map<String,String> row,String ifMatch){
        Rules.check(ifMatch!=null,428,"缺少记录版本，请刷新后重试");
        String value=ifMatch.strip();
        if(value.startsWith("W/")) value=value.substring(2).strip();
        if(value.length()>=2 && value.startsWith("\"") && value.endsWith("\"")) value=value.substring(1,value.length()-1);
        Rules.check(value.matches("[0-9]+"),400,"记录版本无效");
        Rules.check(value.equals(row.get("version")),409,"记录已被他人修改，请刷新后重试");
        return Long.parseLong(value);
    }

    @GetMapping("/{kind}")
    public List<Map<String,String>> list(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
            @RequestParam(required=false) Integer limit,@RequestParam(defaultValue="0") int offset,
            @RequestParam(defaultValue="false") boolean count,jakarta.servlet.http.HttpServletResponse response){
        Rules.check(offset>=0 && (limit==null ? offset==0 : limit>0 && limit<=200),400,"分页参数无效");
        var u=user(principal);
        if(count) response.setHeader("X-Total-Count",Long.toString(db.count(kind,u.role(),u.name())));
        var rows=db.scoped(kind,u.role(),u.name(),limit,offset);
        return new Rules(u,rows.stream().map(this::decode).toList(),db::role).list(kind);
    }
    @Transactional
    @PostMapping("/{kind}")
    public ResponseEntity<Object> create(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
            @RequestBody Map<String,String> body,
            @RequestHeader(value="Idempotency-Key",required=false) String idempotencyKey){
        return write(principal,"POST",kind,idempotencyKey,body,()->{
            lockForCreate(kind,body);
            var rules=rules(principal,dependencies(kind,body));
            var row=rules.create(kind,body);
            byte[] data=row.containsKey("filename")?files.pack(row,body.get("attachment")):null;
            db.insert(row.get("id"),kind,row.get("owner"),row.get("status"),encode(row));
            if(data!=null) db.saveFile(row.get("id"),data);
            row.put("version","1");
            return ok(rules.view(row));
        });
    }
    @Transactional
    @PutMapping("/labs/{id}")
    public ResponseEntity<Object> edit(@AuthenticationPrincipal Jwt principal,@PathVariable String id,
            @RequestBody Map<String,String> body,
            @RequestHeader(value="If-Match",required=false) String ifMatch,
            @RequestHeader(value="Idempotency-Key",required=false) String idempotencyKey){
        return write(principal,"PUT","labs/"+id,idempotencyKey,body,()->{
            db.lockRecord(id);
            var rules=rules(principal,db.byKind("labs"));
            long version=expectedVersion(rules.find("labs",id),ifMatch);
            var row=rules.edit(id,body);
            Rules.check(db.update(id,row.get("status"),encode(row),version)==1,409,"记录已被他人修改，请刷新后重试");
            row.put("version",String.valueOf(version+1));
            return ok(row);
        });
    }
    @Transactional
    @DeleteMapping("/{kind}/{id}")
    public ResponseEntity<Object> delete(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,@PathVariable String id,
            @RequestHeader(value="Idempotency-Key",required=false) String idempotencyKey){
        return write(principal,"DELETE",kind+"/"+id,idempotencyKey,Map.of(),()->{
            var locked=db.lockRecord(id);
            Rules.check(locked!=null,404,"记录不存在");
            mutex(roomMutex((String)locked.get("lab")));
            Rules.check(kind.equals(locked.get("kind")) && locked.get("lab")!=null,404,"未找到记录");
            rules(principal,db.byLab((String)locked.get("lab"))).removable(kind,id);
            db.delete(id);
            return ResponseEntity.noContent().build();
        });
    }

    // 答题不写数据库，也不进入任何写锁。
    @PostMapping("/training/{id}/actions/quiz")
    public Map<String,String> quiz(@AuthenticationPrincipal Jwt principal,@PathVariable String id,
                                   @RequestBody Map<String,String> body){
        return rules(principal,db.one(id)).act("training",id,"quiz",body);
    }

    @Transactional
    @PostMapping("/{kind}/{id}/actions/{action}")
    public ResponseEntity<Object> action(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
            @PathVariable String id,@PathVariable String action,@RequestBody Map<String,String> body,
            @RequestHeader(value="Idempotency-Key",required=false) String idempotencyKey){
        return write(principal,"POST",kind+"/"+id+"/actions/"+action,idempotencyKey,body,()->{
            db.lockRecord(id);
            var rules=rules(principal,db.one(id));
            var row=rules.act(kind,id,action,body);
            if(!row.containsKey("id")) return ok(row);
            long version=Long.parseLong(row.get("version"));
            Rules.check(db.update(id,row.get("status"),encode(row),version)==1,409,"记录状态已变更，请刷新");
            if("repairs".equals(kind) && "progress".equals(action)){
                db.addProgress(UUID.randomUUID().toString(),id,principal.getSubject(),row.get("progress"));
            }else if("repairs".equals(kind) && "finish".equals(action)){
                db.addProgress(UUID.randomUUID().toString(),id,principal.getSubject(),row.get("feedback"));
            }
            row.put("version",String.valueOf(version+1));
            return ok(rules.view(row));
        });
    }
    @GetMapping("/repairs/{id}/progress")
    public List<Map<String,Object>> progress(@AuthenticationPrincipal Jwt principal,@PathVariable String id){
        rules(principal,db.one(id)).find("repairs",id);
        return db.progress(id);
    }
    @GetMapping("/{kind}/{id}/file")
    public ResponseEntity<byte[]> download(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
                                           @PathVariable String id){
        var row=rules(principal,db.one(id)).find(kind,id);
        Rules.check(row.containsKey("filename"),404,"没有附件");
        var filename=ContentDisposition.attachment().filename(row.get("filename"),StandardCharsets.UTF_8).build();
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM)
                .header(HttpHeaders.CONTENT_DISPOSITION,filename.toString())
                .body(files.unpack(id,(byte[])db.file(id).get("ciphertext")));
    }
}
