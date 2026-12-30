package cn.wfit.lab;

import java.util.*;
import java.time.Instant;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import com.nimbusds.jose.jwk.source.ImmutableSecret;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.web.SecurityFilterChain;

@SpringBootApplication
public class Application {
    public static void main(String[] args){SpringApplication.run(Application.class,args);}

    @Bean BCryptPasswordEncoder passwords(){return new BCryptPasswordEncoder(12);}
    @Bean ApplicationRunner accounts(Store db,BCryptPasswordEncoder encoder){
        return args->{
            for(String role:List.of("ADMIN","TEACHER","STUDENT","WORKER")){
                String password=System.getenv("WFIT_"+role+"_PASSWORD");
                String name=role.toLowerCase(Locale.ROOT);
                if(password==null || db.role(name)!=null) continue;
                if(password.length()<12 || password.getBytes(java.nio.charset.StandardCharsets.UTF_8).length>72)
                    throw new IllegalArgumentException("初始密码至少 12 位且不超过 72 字节");
                db.addAccount(name,encoder.encode(password),role);
            }
        };
    }
    @Bean SecretKey jwtKey(@Value("${wfit.jwt}") String text,@Value("${wfit.files}") String other){
        byte[] bytes=Base64.getDecoder().decode(text);
        if(bytes.length!=32 || Arrays.equals(bytes,Base64.getDecoder().decode(other)))
            throw new IllegalArgumentException("需要两份不同的 32 字节密钥");
        return new SecretKeySpec(bytes,"HmacSHA256");
    }
    @Bean FileBox files(@Value("${wfit.files}") String key){return new FileBox(Base64.getDecoder().decode(key));}
    @Bean JwtEncoder encoder(SecretKey key){return new NimbusJwtEncoder(new ImmutableSecret<>(key));}
    @Bean JwtDecoder decoder(SecretKey key){
        return NimbusJwtDecoder.withSecretKey(key).macAlgorithm(MacAlgorithm.HS256).build();
    }
    @Bean SecurityFilterChain security(HttpSecurity http) throws Exception {
        return http.csrf(c->c.disable())
            .sessionManagement(s->s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a->a.requestMatchers(HttpMethod.POST,"/api/v1/login").permitAll()
                .requestMatchers("/api/**").authenticated().anyRequest().permitAll())
            .oauth2ResourceServer(o->o.jwt(j->{})).build();
    }
    static String issue(JwtEncoder encoder,String name){
        var now=Instant.now();
        var claims=JwtClaimsSet.builder().subject(name).issuedAt(now).expiresAt(now.plusSeconds(7200)).build();
        return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(),claims)).getTokenValue();
    }
}
