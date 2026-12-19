import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_DECAL_BYTES } from './decals';
import { DecalsService } from './decals.service';
import { LocalGameGuard } from './local-game.guard';

@Controller('api/game/decals')
@UseGuards(LocalGameGuard)
export class DecalsController {
  constructor(private readonly decals: DecalsService) {}

  @Get()
  status() {
    return this.decals.status();
  }

  @Get('layout/:nation/:tag')
  layout(@Param('nation') nation: string, @Param('tag') tag: string) {
    return this.decals.layout(nation, tag);
  }

  @Get('models/:nation/:tag/:file')
  async model(
    @Param('nation') nation: string,
    @Param('tag') tag: string,
    @Param('file') file: string,
  ) {
    const body = await this.decals.modelFile(nation, tag, file);
    return new StreamableFile(body, { type: 'model/gltf-binary' });
  }

  @Post('hangar')
  hangar(@Body() body: unknown) {
    return this.decals.acceptHangar(body);
  }

  @Post()
  create(@Body() body: unknown) {
    return this.decals.create(body);
  }

  @Put('vehicles/:nation/:tag')
  saveVehicle(
    @Param('nation') nation: string,
    @Param('tag') tag: string,
    @Body() body: unknown,
  ) {
    return this.decals.saveVehicle(nation, tag, body);
  }

  @Get(':id/preview')
  preview(@Param('id') id: string) {
    const image = this.decals.preview(id);
    return new StreamableFile(image.body, { type: image.type });
  }

  @Post(':id/image')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_DECAL_BYTES, files: 1 },
    }),
  )
  upload(
    @Param('id') id: string,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    return this.decals.saveUpload(id, file?.buffer);
  }

  @Post(':id/url')
  uploadUrl(@Param('id') id: string, @Body() body: unknown) {
    return this.decals.saveUrl(id, body);
  }

  @Patch(':id')
  rename(@Param('id') id: string, @Body() body: unknown) {
    return this.decals.rename(id, body);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.decals.remove(id);
  }
}
