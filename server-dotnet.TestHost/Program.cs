using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using server_dotnet.Application.Interfaces;
using server_dotnet.Application.Services;
using server_dotnet.Domain.Entities;
using server_dotnet.Domain.Enums;
using server_dotnet.Infrastructure.Data;
using server_dotnet.Infrastructure.Security;

var builder = WebApplication.CreateBuilder(args);

// ── Database ─────────────────────────────────────────────────────────────────
builder.Configuration["Jwt:Issuer"] = "NidshopLab5";
builder.Configuration["Jwt:Audience"] = "NidshopLab5Client";
builder.Configuration["Jwt:Key"] = "NIDSHOP-LAB5-LOCAL-TEST-ONLY-KEY-2026-000000000";
builder.Services.AddDbContext<ApplicationDbContext>(opt => opt.UseInMemoryDatabase("nidshop_lab5_isolated"));

// ── Application Services ──────────────────────────────────────────────────────
builder.Services.AddScoped<IAuthService,   AuthService>();
builder.Services.AddScoped<IAuthorService, AuthorService>();
builder.Services.AddScoped<IMarketService, MarketService>();
builder.Services.AddScoped<ICartService,   CartService>();

// ── JWT Authentication ────────────────────────────────────────────────────────
builder.Services
    .AddAuthentication(opt =>
    {
        opt.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
        opt.DefaultChallengeScheme    = JwtBearerDefaults.AuthenticationScheme;
    })
    .AddJwtBearer(opt =>
    {
        opt.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer           = true,
            ValidateAudience         = true,
            ValidateLifetime         = true,
            ValidateIssuerSigningKey = true,
            ValidIssuer              = builder.Configuration["Jwt:Issuer"],
            ValidAudience            = builder.Configuration["Jwt:Audience"],
            IssuerSigningKey         = new SymmetricSecurityKey(
                                           Encoding.UTF8.GetBytes(builder.Configuration["Jwt:Key"]!))
        };
    });

// ── Authorization Policies ────────────────────────────────────────────────────
builder.Services.AddAuthorization(opt =>
{
    opt.AddPolicy("AdminOnly",  p => p.RequireRole("Admin"));
    opt.AddPolicy("AuthorOnly", p => p.RequireRole("Author", "Admin"));
    opt.AddPolicy("UserOnly",   p => p.RequireRole("User", "Author", "Admin"));
});

// ── CORS ──────────────────────────────────────────────────────────────────────
builder.Services.AddCors(opt =>
    opt.AddDefaultPolicy(policy =>
        policy.WithOrigins("http://localhost:5173", "http://localhost:3000", "http://localhost:5174")
              .AllowAnyHeader()
              .AllowAnyMethod()));

builder.Services.AddControllers().AddApplicationPart(typeof(server_dotnet.API.Controllers.AuthorController).Assembly);
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

var app = builder.Build();

// Disposable test fixture using the current production controllers and services.
using (var scope = app.Services.CreateScope())
{
 var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
 db.Database.EnsureCreated();
 foreach(var (email,role,nickname) in new[] {
  ("a@nidshop.test",UserRole.User,(string?)null),
  ("b@nidshop.test",UserRole.User,(string?)null),
  ("w@nidshop.test",UserRole.Author,(string?)"nid_artist"),
  ("d@nidshop.test",UserRole.Admin,(string?)null) })
 {
  var u = new AppUser {Email=email,PasswordHash=PasswordHasher.Hash("NidShop1!"),Role=role,AuthorNickname=nickname,Address="Иваново, ул. Тестовая, 1"};
  db.Users.Add(u);
  if(role==UserRole.Author)db.AuthorStatistics.Add(new AuthorStatistic{Id=u.Id});
 }
 db.BaseProducts.AddRange(new BaseProduct{Type=ProductType.TShirt,Color="Black",BasePrice=800m,IsActive=true},new BaseProduct{Type=ProductType.Hoodie,Color="Black",BasePrice=1500m,IsActive=true});
 await db.SaveChangesAsync();
 var author = db.Users.Single(u=>u.Email=="w@nidshop.test");
 var baseProduct = db.BaseProducts.Single(p=>p.Type==ProductType.TShirt);
 foreach(var (id,title,status) in new[] {
  ("10000000-0000-0000-0000-000000000001","Север",DesignStatus.Published),
  ("10000000-0000-0000-0000-000000000002","На модерации",DesignStatus.Moderation) })
 {
  var design = new Design
  {
      Id = Guid.Parse(id),
      AuthorId = author.Id,
      Title = title,
      Status = status,
      Tags = "[\"art\"]",
      ThumbnailUrl = "/images/create/mockup-black-tshirt.jpg",
      BackThumbnailUrl = "/images/create/mockup-black-tshirt-back.png",
  };
  db.Designs.Add(design);
  db.MarketItems.Add(new MarketItem{Id=Guid.Parse(id.Replace("10000000","20000000")),DesignId=design.Id,BaseProductId=baseProduct.Id,FinalPrice=1000m,PopularityScore=7});
 }
 await db.SaveChangesAsync();
}

// ── Middleware ─────────────────────────────────────────────────────────────────
app.UseSwagger();
app.UseSwaggerUI();

app.UseCors();
app.UseAuthentication();
app.UseAuthorization();

app.MapControllers();
app.Run();
