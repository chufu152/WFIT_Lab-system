package cn.wfit.lab;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class Api {
    private final Store db;
    private final ObjectMapper mapper;
    private final BCryptPasswordEncoder passwords;
    private final JwtEncoder jwt;
    private final FileBox files;
    public Api(Store db,ObjectMapper mapper,BCryptPasswordEncoder passwords,JwtEncoder jwt,FileBox files){
        this.db=db;this.mapper=mapper;this.passwords=passwords;this.jwt=jwt;this.files=files;
    }

    @ExceptionHandler(Rules.Problem.class)
    ResponseEntity<Map<String,String>> problem(Rules.Problem e){
        return ResponseEntity.status(e.code).body(Map.of("message",e.getMessage()));
    }
    @PostMapping("/login")
    public Map<String,String> login(@RequestBody Map<String,String> in) {
        String user=in.get("username"),pass=in.get("password");
        String hash=user==null?null:db.hash(user);
        Rules.check(hash!=null && pass!=null && pass.getBytes(StandardCharsets.UTF_8).length<=72 &&
            passwords.matches(pass,hash),401,"账号或密码错误");
        return Map.of("token",Application.issue(jwt,user),"role",db.role(user),"username",user);
    }
    private Map<String,String> decode(String json){
        try{return mapper.readValue(json,new TypeReference<Map<String,String>>(){});}
        catch(JsonProcessingException e){throw new IllegalStateException("记录解析失败",e);}
    }
    private String encode(Map<String,String> row){
        try{return mapper.writeValueAsString(row);}
        catch(JsonProcessingException e){throw new IllegalStateException("记录写入失败",e);}
    }
    private Rules rules(Jwt principal,boolean writing){
        if(writing) db.lock();
        String name=principal.getSubject();
        String role=db.role(name);
        Rules.check(role!=null,401,"账号不可用");
        return new Rules(new Rules.User(name,role),db.all().stream().map(this::decode).toList(),
                account->"WORKER".equals(db.role(account)));
    }
    @GetMapping("/{kind}")
    public List<Map<String,String>> list(@AuthenticationPrincipal Jwt principal,@PathVariable String kind){
        return rules(principal,false).list(kind);
    }
    @Transactional
    @PostMapping("/{kind}")
    public Map<String,String> create(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
                                    @RequestBody Map<String,String> body){
        var rules=rules(principal,true);
        var row=rules.create(kind,body);
        byte[] data=row.containsKey("filename")?files.pack(row,body.get("attachment")):null;
        db.insert(row.get("id"),kind,row.get("owner"),row.get("status"),encode(row));
        if(data!=null) db.saveFile(row.get("id"),data);
        return rules.view(row);
    }
    @Transactional
    @PutMapping("/labs/{id}")
    public Map<String,String> edit(@AuthenticationPrincipal Jwt principal,@PathVariable String id,
                                   @RequestBody Map<String,String> body){
        var row=rules(principal,true).edit(id,body);
        db.update(id,row.get("status"),encode(row));
        return row;
    }
    @Transactional
    @DeleteMapping("/{kind}/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,@PathVariable String id){
        rules(principal,true).removable(kind,id);db.delete(id);
    }
    @Transactional
    @PostMapping("/{kind}/{id}/actions/{action}")
    public Map<String,String> action(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
            @PathVariable String id,@PathVariable String action,@RequestBody Map<String,String> body){
        var rules=rules(principal,true);
        var row=rules.act(kind,id,action,body);
        if(!row.containsKey("id")) return row;
        db.update(id,row.get("status"),encode(row));
        return rules.view(row);
    }
    @GetMapping("/{kind}/{id}/file")
    public ResponseEntity<byte[]> download(@AuthenticationPrincipal Jwt principal,@PathVariable String kind,
                                           @PathVariable String id){
        var row=rules(principal,false).find(kind,id);
        Rules.check(row.containsKey("filename"),404,"没有附件");
        var filename=ContentDisposition.attachment().filename(row.get("filename"),StandardCharsets.UTF_8).build();
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM)
                .header(HttpHeaders.CONTENT_DISPOSITION,filename.toString())
                .body(files.unpack(id,(byte[])db.file(id).get("ciphertext")));
    }
}
