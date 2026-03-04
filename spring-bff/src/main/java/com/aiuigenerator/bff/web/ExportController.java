package com.aiuigenerator.bff.web;

import java.util.Map;

import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/generations")
public class ExportController {

    @PostMapping("/{id}/export")
    public Map<String, Object> exportZip(@PathVariable("id") String generationId) {
        return Map.of("generationId", generationId, "note", "MVP stub - ZIP export not implemented yet");
    }
}
