import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { reserveRequestRateLimits, HttpRateLimitExceededError } from '../../../services/httpRateLimitService';
import { PhotoAssistError, photoProposal, readAssistantPhotos, requirePhotoAssistant, stageAssistantPhotos } from '../../../services/agentPhotoService';
import type { AgentAuth } from '../../auth/authenticateAgent';
import { AgentToolError, calendarDay, jsonResult, requireScope, requireTripAccess, toolErrorResult } from '../access';

const tripId = z.string().uuid();
const toolError = (error:unknown) => toolErrorResult(error instanceof PhotoAssistError
  ? new AgentToolError(error.status===404 ? 'PHOTO_NOT_FOUND' : 'INVALID_INPUT',error.message)
  : error instanceof HttpRateLimitExceededError ? new AgentToolError('RATE_LIMITED','Try again later.') : error);

export function registerPhotoTools(server: McpServer, auth: AgentAuth) {
  if (!auth.scopes.includes('blog:photos')) return;
  const guard = async (id:string) => {
    requireScope(auth,'blog:photos');
    await requireTripAccess(auth,id);
    await requirePhotoAssistant(auth.userId,id);
  };
  server.registerTool('get_trip_blog_photos',{
    title:'Read your trip blog photos',
    description:'List up to 20 blog photos you uploaded on an allowed trip. Pass a date for one day, or omit date to page through the whole trip. Pass thumbnails=true if seeing the image would help; thumbnail links last five minutes. Itinerary place names are context only. Ask the traveler to identify uncertain photos and only propose location facts you can support.',
    inputSchema:z.object({tripId,date:calendarDay.optional(),cursor:z.string().uuid().optional(),thumbnails:z.boolean().optional()}).strict(),
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
  },async ({tripId,date,cursor,thumbnails})=>{
    try {
      await guard(tripId);
      return jsonResult(await readAssistantPhotos(auth.userId,tripId,{date,after:cursor,thumbnails}));
    } catch (error) { return toolError(error); }
  });
  server.registerTool('suggest_trip_blog_photo_updates',{
    title:'Suggest captions and tags for trip blog photos',
    description:'Organize up to 20 photos you found with get_trip_blog_photos. Suggest shared tags for groups of photos, a day cover, a caption, an optional location name and a short verified detail about it. Use a date to constrain changes to one day; omit for the whole trip. Repeat for additional pages. Give a new operationKey for a new batch. The traveler can edit, apply or discard suggestions in the trip blog. This tool does not edit, move, delete or publish any photos.',
    inputSchema:z.object({tripId,date:calendarDay.optional(),operationKey:z.string().min(8).max(100),photos:z.array(photoProposal).min(1).max(20)}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async ({tripId,date,operationKey,photos})=>{
    try {
      await guard(tripId);
      await reserveRequestRateLimits({name:'mcp-blog-photo-suggestions',identities:[auth.userId],limit:20,windowMs:60*60_000});
      return jsonResult(await stageAssistantPhotos(auth.userId,tripId,auth.grantId,auth.clientName,operationKey,date,photos));
    } catch (error) { return toolError(error); }
  });
}

