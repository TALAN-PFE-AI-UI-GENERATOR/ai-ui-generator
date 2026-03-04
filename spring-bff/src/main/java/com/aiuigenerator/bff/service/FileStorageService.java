package com.aiuigenerator.bff.service;

import java.io.IOException;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

@Service
public class FileStorageService {

    private final S3Client s3;
    private final String bucket;

    public FileStorageService(S3Client s3, @Value("${app.minio.bucket}") String bucket) {
        this.s3 = s3;
        this.bucket = bucket;
    }

    public String putToMinio(String objectKey, MultipartFile file) {
        try {
            PutObjectRequest req = PutObjectRequest.builder()
                    .bucket(bucket)
                    .key(objectKey)
                    .contentType(file.getContentType())
                    .build();

            s3.putObject(req, RequestBody.fromBytes(file.getBytes()));
            return objectKey;
        } catch (IOException e) {
            throw new IllegalStateException("Failed to upload to MinIO", e);
        }
    }
}
